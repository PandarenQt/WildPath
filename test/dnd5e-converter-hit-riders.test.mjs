import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {convertActor, convertItem, hitTeleport, outcomesOf, riddenTypes, scoreDrain, sizeStopOf, stagedFailure} from "../scripts/content/dnd5e-to-wildpath.mjs";
import {assertReads} from "./fixtures/converter-reads.mjs";
import {validateActionDefinition} from "../module/helpers/action-definitions.mjs";
import {evaluatePredicate} from "../module/helpers/predicates.mjs";

// Hit riders read from a magic weapon's wording (wave E C4: W1-W5 and Vorpal Sword). Synthetic documents in dnd5e 6.x's
// shape (mechanics only); the wording is the SRD's so each read is pinned to the sentence it reads.
const SRD = {license: "CC-BY-4.0", rules: "2024", book: ""};
const activity = (type, data={}) => ({_id: `act${type}`, type, sort: 0, activation: {type: "action", override: false},
  range: {override: false}, target: {override: false, template: {}, affects: {}}, effects: [], consumption: {targets: []}, ...data});
const passive = (type, data={}) => activity(type, {activation: {type: "", override: false}, ...data});
const save = (dc, ability, data={}) => passive("save", {_id: `actsave${dc}${ability}`, save: {ability, dc: {calculation: "", formula: String(dc)}},
  damage: {parts: []}, ...data});
const attack = (data={}) => activity("attack", {attack: {type: {value: "melee", classification: "weapon"}}, damage: {includeBase: true, parts: []}, ...data});
const actions = result => result.items.filter(item => item.type === "action");
const triggers = item => item.system.ruleElements.filter(rule => rule.type === "Trigger");
const valid = definition => assert.deepEqual(validateActionDefinition(definition).errors, [], definition.label);

/** A magic item made from any base weapon (a template): its one enchantment, a +N, carrying its other activities. */
const template = (name, text, {bonus=1, others={}, critical=null}={}) => ({_id: name.replace(/\W/g, "").padEnd(16, "0").slice(0, 16), name,
  type: "weapon", img: "icons/svg/sword.svg", system: {source: SRD, identifier: name.toLowerCase().replace(/\W+/g, "-"),
    description: {value: `<p>${text}</p>`}, properties: ["mgc"], activities: {...others, e: passive("enchant", {_id: "actenchant", name,
      effects: [{_id: "enchantment00000", riders: {activity: Object.values(others).map(entry => entry._id), effect: [], item: []}}]})}},
  effects: [{_id: "enchantment00000", name, type: "enchantment", transfer: true, system: {changes: [
    {key: "system.magicalBonus", value: bonus, type: "upgrade"},
    ...(critical ? [{key: "activities[attack].damage.critical.bonus", value: critical, type: "add"}] : [])]}}]});
/** A magic weapon of its own (a Mace): its attacks, and whatever else it has. */
const weapon = (name, text, activities) => ({_id: name.replace(/\W/g, "").padEnd(16, "0").slice(0, 16), name, type: "weapon",
  img: "icons/svg/sword.svg", effects: [], system: {source: SRD, identifier: name.toLowerCase().replace(/\W+/g, "-"),
    description: {value: `<p>${text}</p>`}, properties: ["mgc"], type: {value: "simpleM", baseItem: "mace"},
    damage: {base: {number: 1, denomination: 6, types: ["bludgeoning"]}}, activities}});
const enchantOf = result => actions(result).find(item => item.system.definition.enchant);
const extraOf = result => enchantOf(result).system.definition.enchant.effects[0].ruleElements.filter(rule => rule.type === "ExtraDamage");

test("W1: extra dice against creature types, on a template's binding or a weapon's own attacks; never on \"a creature\"", () => {
  const avenger = convertItem(template("Holy Avenger", "When you hit a Fiend or an Undead with it, that creature takes an extra 2d10 Radiant damage."));
  assert.deepEqual(extraOf(avenger), [{schemaVersion: 1, id: "holy-avenger-fiend-undead", type: "ExtraDamage",
    data: {domains: ["damage.weapon"], expression: {type: "dice", number: 2, faces: 10}, damageType: "radiant"},
    predicate: {all: [{tagsAny: ["weapon:{{host}}"]}, {oneOf: {path: "attack.targetType", values: ["fiend", "undead"]}}]}}]);
  const bound = JSON.parse(JSON.stringify(extraOf(avenger)[0].predicate).replaceAll("{{host}}", "sword"));
  assert.deepEqual(["undead", "humanoid"].map(targetType => evaluatePredicate(bound, {tags: ["weapon:sword"], attack: {targetType}}).ok), [true, false]);
  // "of the weapon's type" (curly apostrophe): no type of its own; one ExtraDamage, its id the old row's.
  const slayer = convertItem(template("Giant Slayer", "When you hit a Giant with this weapon, the Giant takes an extra 2d6 damage of the weapon’s type."));
  assert.deepEqual(extraOf(slayer).map(rule => [rule.id, rule.data.damageType]), [["giant-slayer-giant", undefined]]);
  // A weapon of its own: on each of its attacks' own rules (Sun Blade's Undead), and dnd5e's "0" part of that type dropped.
  const mace = convertItem(weapon("Mace of Disruption", "When you hit a Fiend or an Undead with this magic weapon, that creature takes an extra "
    + "2d6 Radiant damage.", {a: attack({damage: {includeBase: true, parts: [{number: null, denomination: 0, bonus: "0", types: ["radiant"]}]}})}));
  const [hit] = actions(mace);
  assert.deepEqual(hit.system.definition.damage.map(component => component.id), ["base"], "the 0 Radiant is gone");
  assert.deepEqual(hit.system.ruleElements.find(rule => rule.type === "ExtraDamage"), {schemaVersion: 1, id: "mace-of-disruption-fiend-undead",
    type: "ExtraDamage", data: {domains: ["damage"], expression: {type: "dice", number: 2, faces: 6}, damageType: "radiant"},
    predicate: {oneOf: {path: "attack.targetType", values: ["fiend", "undead"]}}});
  // Not "a creature" (Sword of Wounding), nor another item's "if the target is a Dragon" (Dwarven Thrower's Giant).
  for ( const text of ["When you hit a creature with an attack using this magic weapon, the target takes an extra 2d6 Necrotic damage.",
    "When you hit with a ranged attack using this weapon, it deals an extra 1d8 Bludgeoning damage, or an extra 2d8 if the target is a Giant."] ) {
    const other = convertItem(weapon("Test Weapon", text, {a: attack()}));
    assert.equal(actions(other)[0].system.ruleElements.some(rule => rule.type === "ExtraDamage"), false, text);
  }
});

test("W2: W1's save rides its template's Action inline, keyed on W1's damage; a passive save it names is that rider, no Item", () => {
  const text = "When you hit a Giant with this weapon, the Giant takes an extra 2d6 damage of the weapon’s type and must succeed on a DC 15 "
    + "Strength saving throw or have the Prone condition.";
  const slayer = convertItem(template("Giant Slayer", text));
  const [rider] = triggers(enchantOf(slayer));
  assert.deepEqual(rider.data, {kind: "reaction", event: "attack.hit", match: {phase: "interrupt", sourceTokenId: "{self}",
    tagsAll: ["extra:giant-slayer-giant"]}, policy: "always", action: {schemaVersion: 1, id: `${enchantOf(slayer).system.definition.id}:save`,
    label: "Giant Slayer", costs: {allOf: []}, range: {type: "special"}, targeting: {type: "single", required: true, count: 1},
    save: {ability: "might", dc: {value: 15}}, effects: [{id: "effect-1", type: "condition", conditionId: "prone", saveOutcomePolicy: "failure"}]}});
  valid(rider.data.action);
  assert.equal(slayer.notes.some(note => /Prone|Giant Slayer:/u.test(note)), false);
  // One carrier: its own passive DC 15 Strength save is that inline rider, not a free Action Item of its own to use by hand.
  const own = convertItem(template("Giant Slayer", text, {others: {s: save(15, "str", {name: "Prone Save"})}}));
  assert.deepEqual(triggers(enchantOf(own)).map(rule => rule.data), [rider.data]);
  assert.equal(actions(own).some(item => item.system.definition.save), false);
  assert.equal(own.notes.some(note => note.includes("passive")), false);
});

test("W3: destroyed at N Hit Points or fewer after the damage, on the damage applied: an inline rider on the first attack, or its save", () => {
  const smiting = convertItem(weapon("Mace of Smiting", "When you roll a 20 on an attack roll made with this weapon, the target takes an extra 7 "
    + "Bludgeoning damage, or 14 Bludgeoning damage if it’s a Construct. If a Construct has 25 Hit Points or fewer after taking this damage, "
    + "it is destroyed.", {a: attack({_id: "actattack0", damage: {includeBase: true, parts: [], critical: {bonus: "7"}}}),
    b: attack({_id: "actattack1", name: "Attack Construct", damage: {includeBase: true, parts: [], critical: {bonus: "14"}}})}));
  const [first, construct] = actions(smiting);
  assert.equal(triggers(construct).length, 0, "the first attack carries it, and the two share the rule id");
  const [rider] = triggers(first);
  assert.deepEqual([rider.data.event, rider.data.match.tagsAll, rider.data.policy, rider.data.action.effects],
    ["damage.applied", ["extra:mace-of-smiting-natural-20"], "always", [{id: "effect-1", type: "condition", conditionId: "dead"}]]);
  valid(rider.data.action);
  const at = (targetType, to) => evaluatePredicate(rider.data.triggerPredicate, {targetType, event: {data: {health: {to}}}}).ok;
  assert.deepEqual([at("construct", 25), at("construct", 26), at("humanoid", 0)], [true, false, false]);
  assert.equal(smiting.notes.some(note => note.startsWith("Mace of Smiting")), false);

  // Its passive save activity (DC 15 Wisdom) is the first attack's inline rider, no free save-or-die Action Item to use by
  // hand: Dead on a failure, Frightened to its user's next turn's end on a success.
  const text = "When you hit a Fiend or an Undead with this magic weapon, that creature takes an extra 2d6 Radiant damage. If the target has 25 "
    + "Hit Points or fewer after taking this damage, it must succeed on a DC 15 Wisdom saving throw or be destroyed. On a successful save, the "
    + "creature has the &amp;Reference[Frightened apply=false] condition until the end of your next turn.";
  const disruption = convertItem(weapon("Mace of Disruption", text, {a: attack(), s: save(15, "wis")}));
  assert.equal(actions(disruption).length, 1, "one carrier, no save Item");
  const [destroying] = triggers(actions(disruption)[0]);
  assert.deepEqual([destroying.data.event, destroying.data.match.tagsAll, destroying.data.policy, destroying.data.triggerPredicate],
    ["damage.applied", ["extra:mace-of-disruption-fiend-undead"], "always", {atMost: {path: "event.data.health.to", value: 25}}]);
  assert.deepEqual(destroying.data.action.effects, [{id: "effect-1", type: "condition", conditionId: "dead", saveOutcomePolicy: "failure"},
    {id: "effect-2", type: "condition", conditionId: "frightened", saveOutcomePolicy: "success",
      duration: {value: 1, units: "rounds", expiry: "sourceTurnEnd"}}]);
  assert.deepEqual([destroying.data.action.save, destroying.data.action.costs], [{ability: "wits", dc: {value: 15}}, {allOf: []}]);
  valid(destroying.data.action);
  assert.equal(disruption.notes.some(note => /passive|rolled/u.test(note)), false);
  // A save its sentence does not name (another DC) is not it: the rider is inline, and that save stays as it was.
  const other = convertItem(weapon("Mace of Disruption", text, {a: attack(), s: save(13, "wis")}));
  assert.deepEqual(triggers(actions(other)[0]).map(rule => [rule.data.event, rule.data.action.save]),
    [["damage.applied", {ability: "wits", dc: {value: 15}}]]);
  assert.ok(other.notes.some(note => note.includes("passive")));
});

test("W4: what a 20 adds beyond its extra damage, keyed on that damage: an Exhaustion level, Temporary Hit Points of its type", () => {
  const sharp = convertItem(template("Sword of Sharpness", "When you attack a creature with this weapon and roll a 20 on the d20 for the attack roll, "
    + "that target takes an extra 14 Slashing damage and gains <span>1 &amp;Reference[Exhaustion]</span> level.", {critical: "14d1[necrotic]"}));
  const [tired] = triggers(enchantOf(sharp));
  assert.deepEqual([tired.data.event, tired.data.match.tagsAll, tired.data.policy, tired.data.action.effects], ["attack.hit",
    ["extra:sword-of-sharpness-natural-20"], "always", [{id: "effect-1", type: "condition", conditionId: "exhaustion", levels: 1}]]);
  valid(tired.data.action);
  const life = convertItem(template("Sword of Life Stealing", "When you attack a creature with this magic weapon and roll a 20 on the d20 for the "
    + "attack roll, that target takes an extra 15 Necrotic damage if it isn’t a Construct or an Undead, and you gain Temporary Hit Points equal "
    + "to the amount of Necrotic damage taken.", {critical: "15[necrotic]"}));
  const [drain] = triggers(enchantOf(life));
  assert.deepEqual([drain.data.match.tagsAll, drain.data.action.rider, drain.data.action.effects], [["extra:sword-of-life-stealing-natural-20"],
    {healing: [{id: "drain", appliesTo: "source", amount: {damage: ["necrotic"]}, healingType: "temporary"}]}, undefined]);
  valid(drain.data.action);
  // No 20's extra damage it confirms: nothing to key on, so no rider.
  const plain = convertItem(template("Test Sword", "When you attack a creature with this weapon and roll a 20 on the d20 for the attack roll, "
    + "that target takes an extra 14 Slashing damage and gains 1 Exhaustion level."));
  assert.deepEqual(triggers(enchantOf(plain)), []);
});

test("W5: a 20's slaying save rides its carrier inline from the save it names, which makes no Item of its own (never free by hand)", () => {
  const text = "<strong>Life Stealing.</strong> The weapon has [[/r 1d8 + 1]] charges. When you attack a creature that has fewer than 100 Hit "
    + "Points with this weapon and roll a 20 on the d20 for the attack roll, the creature must succeed on a DC 15 Constitution saving throw or "
    + "be slain instantly. Constructs and Undead succeed on the save automatically.";
  const charge = {targets: [{type: "activityUses", value: "1"}]};
  const lifeStealing = save(15, "con", {name: "Life Stealing", activation: {type: "action", override: false}, consumption: charge,
    uses: {spent: 0, recovery: [], max: "5"}});
  const stealer = convertItem(template("Nine Lives Stealer", text, {bonus: 2, others: {s: lifeStealing}}));
  const [rider] = triggers(enchantOf(stealer));
  assert.deepEqual([rider.id, rider.data.event, rider.data.match, rider.data.policy], ["hit-rider-slain", "attack.hit",
    {phase: "interrupt", sourceTokenId: "{self}", tagsAll: ["enchanted:nine-lives-stealer"]}, "always"]);
  // The save makes no Item of its own (no save-or-die Action to use by hand), and leaves no "what it does" note.
  assert.deepEqual(actions(stealer).filter(item => item.system.definition.save), []);
  assert.equal(actions(stealer).length, 1);
  assert.equal(stealer.notes.some(note => /rolled|passive/u.test(note)), false);
  // Inline: its charge, which the carrier now grants, and no Action in the middle of a hit; Dead on a failure.
  const charges = rider.data.action.costs.allOf;
  assert.deepEqual(charges.map(cost => cost.capability), ["nine-lives-stealer-life-stealing"]);
  assert.ok(enchantOf(stealer).system.ruleElements.some(rule => (rule.type === "GrantResource")
    && (rule.data.resourceId === "nine-lives-stealer-life-stealing")), "its charges ride the carrier");
  assert.equal(new Set(enchantOf(stealer).system.ruleElements.map(rule => rule.id)).size, enchantOf(stealer).system.ruleElements.length, "no rule twice");
  assert.deepEqual(rider.data.action.save, {ability: "fortitude", dc: {value: 15}, rollOutcomes: [{type: "RollOutcome",
    data: {domains: ["save"], outcome: "automatic-success"}, predicate: {oneOf: {path: "save.saverType", values: ["construct", "undead"]}}}]});
  assert.deepEqual(rider.data.action.effects, [{id: "effect-1", type: "condition", conditionId: "dead", saveOutcomePolicy: "failure"}]);
  assert.match(rider.data.action.id, /:slain$/u);
  valid(rider.data.action);
  const of = (die, value, targetType) => evaluatePredicate(rider.data.triggerPredicate, {targetType, targetHealth: {value},
    event: {data: {attackResults: [{roll: {die}}]}}}).ok;
  assert.deepEqual([of(20, 99, "humanoid"), of(20, 100, "humanoid"), of(19, 10, "humanoid"), of(20, 10, "undead"), of(20, 10, "construct")],
    [true, false, false, false, false]);
  // A save of another DC is not the one it names: no rider.
  const other = convertItem(template("Nine Lives Stealer", text, {others: {s: save(13, "con", {name: "Life Stealing",
    activation: {type: "action", override: false}})}}));
  assert.deepEqual(actions(other).flatMap(triggers), []);
  // Its save stays an Action, its template's binding's (grantedActions) as a template's other Actions are.
  assert.equal(enchantOf(other).system.definition.enchant.effects[0].grantedActions.filter(entry => entry.system.definition.save).length, 1,
    "its save keeps its Action");

  // Giants' Bane: its 1000 damage dropped for Dead, a Giant only, while either paired item is worn attuned; the SRD Hill
  // belt's other spelling counts too, so nothing of the pair is by hand.
  const hammer = convertItem(template("Hammer of Thunderbolts", "<strong>Giant's Bane.</strong> While you are attuned to the weapon and wearing "
    + "either a Belt of Giant Strength or Gauntlets of Ogre Power to which you are also attuned, you gain the following benefits: "
    + "<strong>Giants' Bane.</strong> When you roll a 20 on the d20 for an attack roll made with this weapon against a Giant, the creature must "
    + "succeed on a DC 17 Constitution saving throw or die.", {others: {s: save(17, "con", {name: "Giants' Bane (On Crit)",
    activation: {type: "action", override: false}, damage: {parts: [{number: null, denomination: null, bonus: "1000", types: []}]}})}}));
  // No free 1000-damage save Action beside it.
  assert.deepEqual(actions(hammer).filter(item => item.system.definition.save), []);
  const [giants] = triggers(enchantOf(hammer));
  assert.deepEqual([giants.data.action.damage, giants.data.action.costs], [undefined, {allOf: []}]);
  assert.deepEqual(giants.data.whileFeature, ["belt-of-giant-strength", "hil-belt-of-giant-strength", "gauntlets-of-ogre-power"]);
  assert.deepEqual(giants.data.triggerPredicate, {all: [{atLeast: {path: "event.data.attackResults.0.roll.die", value: 20}},
    {equals: {path: "targetType", value: "giant"}}]});
  valid(giants.data.action);
  assert.ok(!hammer.notes.some(note => note.startsWith("hit rider: only an item")), "no pair note");

  // A weapon of its own (no template): its attacks carry `hit:<item>`, and its first attack the rider on that tag.
  const maul = convertItem(weapon("Test Maul", "When you roll a 20 on the d20 for an attack roll made with this weapon against a Giant, the "
    + "creature must succeed on a DC 17 Constitution saving throw or die.", {a: attack(), s: save(17, "con", {activation: {type: "action", override: false}})}));
  const [swing] = actions(maul);
  assert.ok(swing.system.definition.tags.includes("hit:test-maul"));
  assert.deepEqual(triggers(swing).map(rule => rule.data.match.tagsAll), [["hit:test-maul"]]);
  // Gear whose first activity is the save folded into the rider: that save held the document's id, which its gear does not
  // take (it would otherwise inherit a world copy's old grant of the save's Action).
  const club = {...weapon("Test Club", "When you roll a 20 on the d20 for an attack roll made with this weapon against a Giant, the "
    + "creature must succeed on a DC 17 Constitution saving throw or die.", {s: save(17, "con", {activation: {type: "action", override: false}}), a: attack()}),
  type: "equipment"};
  const clubbed = convertItem(club);
  assert.deepEqual(actions(clubbed).filter(item => item.system.definition.save), []);
  assert.ok(clubbed.items.some(item => item.type === "gear"), "it is gear");
  assert.equal(clubbed.items.some(item => item._id === club._id), false, "nothing takes the folded save's id");
});

test("Vorpal Sword: a 20 offers two options sharing one key, cut off a head or the extra damage; no Critical Hit note", () => {
  const vorpal = convertItem(template("Vorpal Sword", "When you use this weapon to attack a creature that has at least one head and roll a 20 on "
    + "the d20 for the attack roll, you cut off one of the creature’s heads. The creature dies if it can’t survive without the lost head. "
    + "Such a creature instead takes an extra 30 Slashing damage from the hit.", {bonus: 3, critical: 30}));
  const [head, instead] = triggers(enchantOf(vorpal));
  for ( const option of [head, instead] ) {
    assert.deepEqual([option.data.match.tagsAll, option.data.onceKey, option.data.policy, option.data.triggerPredicate],
      [["enchanted:vorpal-sword"], "vorpal-sword", undefined, {atLeast: {path: "event.data.attackResults.0.roll.die", value: 20}}]);
    valid(option.data.action);
  }
  assert.deepEqual(head.data.action.effects, [{id: "effect-1", type: "condition", conditionId: "dead"}]);
  assert.deepEqual(instead.data.action.rider, {damage: [{id: "instead", expression: {type: "constant", value: 30}, damageType: "slashing"}]});
  assert.equal(vorpal.notes.some(note => note.startsWith("damage: dnd5e's extra")), false);
  assert.ok(vorpal.notes.some(note => note.startsWith("hit rider: whether a creature has a head")));
});

const HIT = "[[/attack extended]]. [[/damage average extended]]";
const SAVE = "Dexterity Saving Throw: DC [[lookup @save.dc.value]], each creature in a 10-foot-radius Sphere.";
const untilTurn = expiry => ({value: 1, units: "rounds", expiry});

test("outcomesOf: what a stat block's hit or failed save gives, with its size limit, time and end", () => {
  assertReads(text => outcomesOf(text), {none: [], reads: [
    {name: "timed by its giver", text: `${HIT}, and the target has the &amp;Reference[Poisoned apply=false] condition until the start of the wyvern's next turn.`,
      expected: [{on: "hit", conditionId: "poisoned", duration: untilTurn("sourceTurnStart")}]},
    {name: "timed by its creature", text: `${HIT}, and the target has the Deafened condition until the end of its next turn.`,
      expected: [{on: "hit", conditionId: "deafened", duration: untilTurn("targetTurnEnd")}]},
    {name: "a size limit", text: `${HIT}. If the target is a Medium or smaller creature, it has the &amp;Reference[Prone] condition.`,
      expected: [{on: "hit", conditionId: "prone", maxSize: "medium"}]},
    {name: "a failure", text: `${SAVE} Failure: [[/damage average]]. If the target is a Large or smaller creature, it has the Prone condition. Success: Half damage only.`,
      expected: [{on: "failure", conditionId: "prone", maxSize: "large"}]},
    {name: "a space before the colon", text: "Wisdom Saving Throw: DC 11, one creature. Failure : The target has the Frightened condition until the start of the [[lookup @name lowercase]]{monster}'s next turn.",
      expected: [{on: "failure", conditionId: "frightened", duration: untilTurn("sourceTurnStart")}]},
    {name: "ending with a grapple", text: "[[/attack extended]]. Hit: The target has the Grappled condition (escape DC 14), and the target has the Poisoned condition until the grapple ends.",
      expected: [{on: "hit", conditionId: "grappled"}, {on: "hit", conditionId: "poisoned", endsWith: "grappled"}]},
    {name: "burning", text: `${HIT}. If the target is a creature or a flammable object that isn't being worn or carried, it starts burning.`,
      expected: [{on: "hit", conditionId: "burning"}]},
    {name: "the next attack against it", text: `${HIT}, and the next attack roll made against the target before the start of the worg's next turn has Advantage.`,
      expected: [{on: "hit", attacked: "advantage", duration: untilTurn("sourceTurnStart")}]},
    {name: "its user's own next attack", text: `${HIT}, and the pirate captain has Advantage on the next attack roll it makes before the end of this turn.`,
      expected: [{on: "hit", attacks: "advantage", duration: {value: 0, units: "turns", expiry: "turnEnd"}}]},
    {name: "a halved Speed", text: `${SAVE} Failure: [[/damage average]] damage, and the target's Speed is halved until the end of its next turn.`,
      expected: [{on: "failure", halved: true, duration: untilTurn("targetTurnEnd")}]},
    {name: "a die off its rolls", text: `${SAVE} Failure: [[/damage average]] damage. Until the end of its next turn, the target rolls [[/r 1d8]] whenever it makes an ability check or attack roll and subtracts the number rolled from the D20 Test.`,
      expected: [{on: "failure", subtracts: {type: "dice", number: 1, faces: 8}, duration: untilTurn("targetTurnEnd")}]},
    {name: "no Bonus Action or Reaction", text: `${HIT}. Until the end of its next turn, the target can't take a &amp;Reference[Bonus Action] or &amp;Reference[Reaction].`,
      expected: [{on: "hit", barred: ["bonus", "reaction"], duration: untilTurn("targetTurnEnd")}]},
    {name: "and one of a move and an action", text: `${HIT}. Until the end of its next turn, the target can't take a Bonus Action or Reaction, its Speed decreases by 10 feet, and it can move or take one action on its turn, not both.`,
      expected: [{on: "hit", barred: ["bonus", "reaction"], moveOrAct: true, duration: untilTurn("targetTurnEnd")}]},
    {name: "no Reaction, timed by its giver", text: `${HIT}, and the target can't take &amp;Reference[Reaction] until the start of the [[lookup @name lowercase]]{monster}'s next turn.`,
      expected: [{on: "hit", barred: ["reaction"], duration: untilTurn("sourceTurnStart")}]}
  ], misses: [
    {name: "Reactions alone", text: `${HIT}. Until the end of its next turn, the target can't take Reactions.`},
    {name: "Reactions with no time", text: `${HIT}, and the target can't take Reactions.`},
    {name: "only under a condition", text: `${HIT}. Until the end of its next turn, the target can't take a Bonus Action or Reaction if it is Frightened.`},
    {name: "an object only", text: `${HIT}. If the target is a flammable object that isn't being worn or carried, it starts burning.`},
    {name: "another condition on it", text: `${HIT}. If this damage reduces the target to 0 Hit Points, it has the Poisoned condition.`},
    {name: "a creature type", text: `${HIT}. If the target is a Humanoid, it has the Paralyzed condition.`},
    {name: "whom it reaches", text: "Dexterity Saving Throw: DC 16, one creature within 5 feet that has the Prone condition. Failure: 17 (2d10 + 6) Bludgeoning damage."},
    {name: "a stage", text: "Constitution Saving Throw: DC 13, each creature in a Cone. First Failure: The target has the Incapacitated condition. Second Failure: The target has the Paralyzed condition."},
    {name: "a second stage after a plain Failure", text: `${SAVE} Failure: [[/damage average]] damage. Second Failure: The target has the Unconscious condition for 10 minutes.`},
    {name: "every attack this turn", text: `${HIT}, and the pirate captain has Advantage on attack rolls before the end of this turn.`},
    {name: "a success", text: `${SAVE} Failure: [[/damage average]] damage. Success: The target has the Prone condition.`}
  ]});
});

const beast = (text, activities, effects=[]) => convertActor({_id: "testBeast0000000", name: "Test Beast", type: "npc", items: [{_id: "testBite00000000",
  name: "Bite", type: "weapon", img: "icons/svg/sword.svg", effects, system: {source: SRD, identifier: "bite", description: {value: `<p>${text}</p>`},
    properties: [], type: {value: "natural"}, damage: {base: {number: 1, denomination: 6, types: ["piercing"]}}, activities}}],
system: {source: SRD, details: {cr: 1, biography: {value: ""}}, abilities: {}, attributes: {hp: {max: 9}, movement: {walk: "30"}, ac: {flat: 12}},
  traits: {size: "med"}}}).actor.items.find(entry => entry.name === "Bite").system.definition;

test("a stat block's hit gives the condition its text names, once, and times the one it had", () => {
  const poison = `${HIT}, and the target has the Poisoned condition until the start of the beast's next turn.`;
  const given = {id: "effect-1", type: "condition", conditionId: "poisoned", duration: untilTurn("sourceTurnStart")};
  const missing = beast(poison, {a: attack()});
  assert.deepEqual(missing.effects, [given]);
  valid(missing);
  const untimed = {_id: "effpoison0000000", name: "Poisoned", statuses: ["poisoned"], changes: [], transfer: false,
    duration: {value: null, units: "seconds", expiry: null}};
  assert.deepEqual(beast(poison, {a: attack({effects: [{_id: "effpoison0000000"}]})}, [untimed]).effects, [given], "not twice");
  const worg = beast(`${HIT}, and the next attack roll made against the target before the start of the beast's next turn has Advantage.`, {a: attack()});
  assert.deepEqual([worg.effects[0].endsWhen, worg.effects[0].ruleElements[0].data, worg.effects[0].duration],
    ["attacked", {domains: ["attacked"], mode: "advantage"}, untilTurn("sourceTurnStart")]);
  valid(worg);
  const roper = beast("[[/attack extended]]. Hit: The target has the Grappled condition (escape DC 14), and the target has the Poisoned condition until the grapple ends.",
    {a: attack()});
  assert.deepEqual(roper.effects.find(effect => effect.conditionId === "poisoned").metadata.endsWhen, {when: "statusEnds", status: "grappled"});
  valid(roper);
  const croc = beast("[[/attack extended]]. Hit: The target has the Grappled condition (escape DC 12). While Grappled, the target has the &amp;Reference[Restrained apply=false] condition.",
    {a: attack({effects: [{_id: "effectheld000000"}]})}, [{_id: "effectheld000000", name: "Held", statuses: ["grappled", "restrained"]}]);
  assert.deepEqual(croc.effects.find(effect => effect.conditionId === "restrained").metadata.endsWhen, [{when: "statusEnds", status: "grappled"}]);
  // The grapple ends with its grappler Incapacitated, or beyond the Action's own reach.
  const ends = feet => [{when: "incapacitated", of: "source"}, {when: "sourceFar", feet}];
  assert.deepEqual(roper.effects.find(effect => effect.conditionId === "grappled").metadata.endsWhen, ends(5));
  assert.equal(beast(`${HIT}.`, {a: attack()}).effects, undefined);
});

test("an Ice Spear, thrown or not, takes the Bonus Action and Reaction of whom it hits, and lets it move or act", () => {
  const {items} = JSON.parse(readFileSync(new URL("../packs/_source/srd-creatures/ice-devil-mmIceDevil000000.json", import.meta.url), "utf8"));
  const spears = items.filter(entry => entry.name.startsWith("Ice Spear"));
  assert.equal(spears.length, 2);
  for ( const {system: {definition}} of spears ) {
    valid(definition);
    const [slow, barred] = definition.effects;
    assert.deepEqual([slow.name, barred.duration], ["Speed -10", untilTurn("targetTurnEnd")]);
    assert.deepEqual(barred.ruleElements.map(({type, data, predicate}) => [type, data.resources, data.maximum, predicate?.atLeast.path]), [
      ["ResourceCap", ["bonus", "reaction"], 0, undefined],
      ["ResourceCap", ["action", "bonus"], 0, "actorSystem.resources.movement.spent"],
      ["ResourceCap", ["movement", "bonus"], 0, "actorSystem.resources.action.spent"]]);
  }
});

test("a hit that bars Reactions until its attacker's next turn caps them (a Balor's Lightning Blade), once", () => {
  const cap = {schemaVersion: 1, id: "no-reaction", type: "ResourceCap", data: {resources: ["reaction"], maximum: 0}};
  const {items} = JSON.parse(readFileSync(new URL("../packs/_source/srd-creatures/balor-mmBalor000000000.json", import.meta.url), "utf8"));
  const {definition} = items.find(entry => entry.name === "Lightning Blade").system;
  valid(definition);
  assert.deepEqual(definition.effects.map(({ruleElements, duration}) => [ruleElements, duration]), [[[cap], untilTurn("sourceTurnStart")]]);
  // An effect of its own that says it already is not doubled.
  const text = `${HIT}, and the target can't take Reactions until the start of the beast's next turn.`;
  const own = beast(text, {a: attack({effects: [{_id: "effslowed0000000"}]})}, [{_id: "effslowed0000000", name: "Slowed", statuses: [], changes: [],
    transfer: false, description: "<p>The target can't take Reactions.</p>", duration: {value: 1, units: "rounds"}}]);
  assert.deepEqual(own.effects.flatMap(effect => effect.ruleElements ?? []).map(rule => rule.data.resources), [["reaction"]]);
});

test("the committed grapples end beyond their own reach, and what lasts until the grapple ends with them", () => {
  const read = (file, item) => {
    const document = JSON.parse(readFileSync(new URL(`../packs/_source/${file}.json`, import.meta.url), "utf8"));
    return (document.items ?? [document]).find(entry => entry.name.startsWith(item)).system;
  };
  const endings = (file, item) => {
    const {definition} = read(file, item);
    valid(definition);
    return Object.fromEntries(definition.effects.map(effect => [effect.conditionId ?? effect.slug,
      [effect.metadata?.endsWhen ?? []].flat().map(ending => ending.feet ?? ending.status ?? ending.when)]));
  };
  assert.deepEqual(endings("srd-creatures/roper-mmRoper000000000", "Tentacle"), {grappled: ["incapacitated", 60], poisoned: ["grappled"]});
  assert.deepEqual(endings("srd-creatures/roc-mmRoc00000000000", "Talons"), {grappled: ["incapacitated", 5], restrained: ["grappled"]});
  // A creature in its grappler's own space: no reach to leave.
  assert.deepEqual(endings("srd-creatures/water-elemental-mmWaterElemental", "Whelm"), {grappled: ["incapacitated"], restrained: ["grappled"]});
  assert.deepEqual(endings("srd-items/unarmed-strike-grapple-shove-1rgqyg51v8jed100", "Unarmed Strike").grappled, ["incapacitated", 5]);
  // "While Grappled, the target has the Restrained condition" is the same, and a vehicle's grapple ends as a creature's.
  for ( const [file, reach] of [["crocodile-mmCrocodile00000", 5], ["giant-crocodile-mmGiantCrocodile", 5], ["tyrannosaurus-rex-mmTyrannosaurusR", 10]] ) {
    assert.deepEqual(endings(`srd-creatures/${file}`, "Bite"), {grappled: ["incapacitated", reach], restrained: ["grappled"]}, file);
  }
  assert.deepEqual(endings("srd-creatures/giant-octopus-mmGiantOctopus00", "Tentacles"), {grappled: ["incapacitated", 5], restrained: ["grappled"]});
  assert.deepEqual(endings("srd-creatures/apparatus-of-the-crab-dmgApparatusofKw", "Grapple Attack"), {grappled: ["incapacitated", 5]});
  // A swallow takes every Grappled off whom it swallows, no larger than it swallows.
  for ( const [file, extra] of [["giant-frog-mmGiantFrog00000", {maxSize: "small"}], ["giant-toad-mmGiantToad00000", {maxSize: "medium"}],
    ["behir-mmBehir000000000", {saveOutcomePolicy: "failure"}], ["purple-worm-mmPurpleWorm0000", {saveOutcomePolicy: "failure"}],
    ["remorhaz-mmRemorhaz000000", {saveOutcomePolicy: "failure"}], ["tarrasque-mmTarrasque00000", {saveOutcomePolicy: "failure"}],
    ["kraken-mmKraken00000000", {saveOutcomePolicy: "failure", maxSize: "large"}]] ) {
    const {id, ...freed} = read(`srd-creatures/${file}`, "Swallow").definition.effects.find(effect => effect.conditionId === "grappled");
    assert.deepEqual(freed, {type: "condition", conditionId: "grappled", levels: -1, ...extra}, file);
  }
  // A swallow is no grapple: its Restrained stays as it was.
  assert.equal(endings("srd-creatures/purple-worm-mmPurpleWorm0000", "Swallow").restrained?.includes("grappled") ?? false, false);
  assert.equal(read("srd-creatures/shambling-mound-mmShamblingMound", "Engulf (Save)").definition.effects.find(effect => effect.conditionId === "grappled")
    .metadata.dragsFree, true);
  assert.deepEqual([read("srd-creatures/bugbear-warrior-mmBugbearWarrior", "Abduct"), read("srd-items/grappler-phbftGrappler000", "Grappler")]
    .map(({ruleElements}) => ruleElements.filter(rule => rule.data.domains?.[0].startsWith("grapple.")).flatMap(rule => rule.data.domains)),
  [["grapple.drag"], ["grapple.drag.smaller"]]);
});

test("sizeStopOf: the size a stat block's hit or failure stops at, and the conditions any size takes", () => {
  assertReads(sizeStopOf, {reads: [
    {name: "a plain rider", text: "Hit: 5 damage. If the target is a Medium or smaller creature, it has the Prone condition.", expected: {maxSize: "medium", before: []}},
    {name: "a charge", text: "Hit: 5 damage. If the target is a Large or smaller creature and the beast moved 20+ feet straight toward it immediately before the hit, "
      + "the target has the Prone condition.", expected: {maxSize: "large", before: []}},
    {name: "after what any size takes", text: "Hit: 5 damage, and the target has the Poisoned condition. If the target is Large or smaller, it has the Grappled condition.",
      expected: {maxSize: "large", before: ["poisoned"]}},
    {name: "stuck to it", text: "A Huge or smaller creature adhered to the beast has the Grappled condition.", expected: {maxSize: "huge", before: []}},
    {name: "swallowed", text: "The beast swallows a Small or smaller target it is grappling.", expected: {maxSize: "small", before: []}}
  ], misses: [
    {name: "an object", text: "You touch one Large or smaller object that isn't being worn or carried."},
    {name: "whom the save is on", text: "Strength Saving Throw: DC 12, one Medium or smaller creature the beast can see within 5 feet."},
    {name: "whose space it enters", text: "The beast can move through the spaces of Medium or smaller creatures."}
  ]});
});

test("a stat block's hit puts what hangs on its size limit only on a creature that small", () => {
  const wolf = beast(`${HIT}. If the target is a Medium or smaller creature, it has the Prone condition.`,
    {a: attack({effects: [{_id: "effectprone00000"}]})}, [{_id: "effectprone00000", name: "Prone", statuses: ["prone"]}]);
  assert.deepEqual(wolf.effects.map(effect => [effect.conditionId, effect.maxSize]), [["prone", "medium"]]);
  const crab = beast(`${HIT}, and the target has the Poisoned condition. If the target is a Large or smaller creature, it has the Grappled condition (escape DC 11), `
    + "and it has the Restrained condition until the grapple ends.", {a: attack({effects: [{_id: "effectall0000000"}]})},
  [{_id: "effectall0000000", name: "Held", statuses: ["poisoned", "grappled", "restrained"]}]);
  assert.deepEqual(crab.effects.map(effect => [effect.conditionId, effect.maxSize]), [["poisoned", undefined], ["grappled", "large"], ["restrained", "large"]]);
  valid(crab);
  // dnd5e aims a Mimic's Adhesive at its user: it is the creature stuck to it that is Grappled.
  const stuck = who => beast(`The beast adheres to anything that touches it. ${who} has the Grappled condition (escape DC 13).`,
    {a: activity("utility", {range: {units: "self", override: false}, target: {override: false, template: {}, affects: {type: "self"}}, effects: [{_id: "effectgrapple000"}]})},
    [{_id: "effectgrapple000", name: "Grappled", statuses: ["grappled"]}]);
  const adhesive = stuck("A Huge or smaller creature adhered to the beast");
  assert.deepEqual([adhesive.targeting, adhesive.range.type, adhesive.effects[0].maxSize],
    [{type: "single", required: true, count: 1, notSelf: true}, "touch", "huge"]);
  valid(adhesive);
  assert.equal(stuck("The beast").targeting.type, "self");
});

test("riddenTypes: the creatures the save a hit brings is on", () => {
  const read = who => `Hit: 5 damage. If the target is ${who}, it is subjected to the following effect. Constitution Saving Throw: DC 10.`;
  assertReads(riddenTypes, {reads: [
    {name: "all but one type", text: read("a non-Undead creature"), expected: {not: {oneOf: {path: "targetType", values: ["undead"]}}}},
    {name: "one type", text: read("a Humanoid"), expected: {oneOf: {path: "targetType", values: ["humanoid"]}}},
    {name: "a spared type, its species by hand", text: read("a creature that isn\u2019t an Undead or elf"), expected: {not: {oneOf: {path: "targetType", values: ["undead"]}}}}
  ], misses: [
    {name: "any creature", text: read("a creature")},
    {name: "a wound it has", text: read("a creature and doesn't already have a wound")},
    {name: "another effect", text: "If the target is a Humanoid, it has the Paralyzed condition."}
  ]});
});

const hitItem = (name, text, activities, effects) => convertItem({_id: "testHitItem00000", name, type: "weapon", img: "icons/svg/sword.svg", effects,
  system: {source: SRD, identifier: name.toLowerCase(), description: {value: `<p>${text}</p>`}, properties: [], type: {value: "natural"},
    damage: {base: {number: 1, denomination: 6, types: ["slashing"]}}, activities}}).items;

test("the save a hit brings is free and asked on that hit, even where dnd5e gives it an Action", () => {
  const claw = follows => hitItem("Claw", `${HIT}. If the target is a non-Undead creature, ${follows} Constitution Saving Throw: DC 10. Failure: The target has the Paralyzed `
    + "condition until the end of its next turn.", {a: attack(), b: save(10, ["con"], {activation: {type: "action", override: false}, effects: [{_id: "para000000000000"}]})},
  [{_id: "para000000000000", name: "Paralyzed", statuses: ["paralyzed"]}]).find(item => item.system.definition.save);
  const rider = claw("it is subjected to the following effect.");
  assert.deepEqual([rider.system.definition.costs, rider.flags.wildpath.reactionPolicy], [{allOf: []}, "always"]);
  const [{data}] = triggers(rider);
  assert.deepEqual([data.event, data.match.tagsAll], ["attack.hit", ["hit:claw"]]);
  assert.deepEqual(["undead", "humanoid"].map(targetType => evaluatePredicate(data.triggerPredicate, {targetType}).ok), [false, true]);
  const own = claw("the beast can try to hold it.");
  assert.deepEqual([own.system.definition.costs.allOf.map(cost => cost.capability), triggers(own)], [["action"], []], "a save of its own keeps its Action");
});

test("a second stage dnd5e gives an activity of its own is the first save's repeat, and no Action", () => {
  const staged = "Constitution Saving Throw: DC 11. First Failure: The target has the Restrained condition and repeats the save at the end of its next turn if it is "
    + "still Restrained, ending the effect on itself on a success. Second Failure: The target has the Petrified condition instead of the Restrained condition.";
  const items = hitItem("Gaze", staged, {a: save(11, ["con"], {_id: "actfirst", name: "First Save", activation: {type: "bonus", override: false}, effects: [{_id: "restrained000000"}]}),
    b: save(11, ["con"], {_id: "actsecond", name: "Second Save", activation: {type: "turnEnd", override: false}, effects: [{_id: "petrified0000000"}]})},
  [{_id: "restrained000000", name: "Restrained", statuses: ["restrained"], duration: {value: 1, units: "turns", expiry: "turnStart"}}, {_id: "petrified0000000", name: "Petrified", statuses: ["petrified"]}]);
  assert.equal(items.length, 1);
  assert.deepEqual(items[0].system.definition.effects, [{id: "effect-1", type: "condition", conditionId: "restrained", saveOutcomePolicy: "failure", repeatSave: "turnEnd",
    metadata: {repeatSave: {failures: 1, failed: [{id: "failed-1", type: "condition", conditionId: "petrified"}]}}}]);
  valid(items[0].system.definition);
});

test("a hit that lowers an ability score rolls how much as it lands, instead of offering each amount", () => {
  const read = text => scoreDrain({name: "Swipe", system: {description: {value: text}}})?.amount ?? null;
  assert.deepEqual(read(`${HIT}, and the target's Strength score decreases by [[/r 1d4]].`), {formula: "1d4"});
  assert.equal(read("The target's Hit Point maximum decreases by [[/r 1d4]]."), null);
  const less = value => ({_id: `less${-value}00000000000`, name: `STR -${-value}`, statuses: [], system: {changes: [{key: "system.abilities.str.value", value, type: "add"}]}});
  const items = hitItem("Swipe", `${HIT}, and the target's Strength score decreases by [[/r 1d4]].`,
    {a: attack(), b: activity("utility", {effects: [{_id: less(-1)._id}, {_id: less(-2)._id}]})}, [less(-1), less(-2)]);
  assert.equal(items.length, 1);
  const [effect] = items[0].system.definition.effects;
  assert.deepEqual([effect.stack, effect.amount, effect.ruleElements[0].type, effect.ruleElements[0].data.ability], ["separate", {formula: "1d4"}, "AbilityScore", "might"]);
  valid(items[0].system.definition);
});

test("a breath's two stages: the second has its own time, and its own repeated save", () => {
  const first = "The target has the Incapacitated condition until the end of its next turn,";
  const again = "and it repeats the save at the end of each of its turns, ending the effect on itself on a success. After 1 minute, it succeeds automatically.";
  const stages = failed => ({condition: "incapacitated", repeatSave: "turnEnd", failures: 1, failed: [{id: "failed-1", type: "condition", ...failed}]});
  assertReads(stagedFailure, {reads: [
    {text: `First Failure: ${first} when it repeats the save. Second Failure: The target has the Paralyzed condition, ${again}`,
      expected: stages({conditionId: "paralyzed", duration: {value: 1, units: "minutes"}, repeatSave: "turnEnd"})},
    {text: `Failure: ${first} at which point it repeats the save. Second Failure: The target has the Unconscious condition for 10 minutes.`,
      expected: stages({conditionId: "unconscious", duration: {value: 10, units: "minutes"}})}
  ], misses: [
    {name: "one stage", text: `Failure: The target has the Paralyzed condition, ${again}`},
    {name: "no time for the second", text: `Failure: ${first} at which point it repeats the save. Second Failure: The target has the Unconscious condition until it wakes.`}]});

  const items = hitItem("Breath", `<em>Constitution Saving Throw:</em> DC 18, each creature in a 60-foot Cone. Failure: ${first} at which point it repeats the save. Second Failure: `
    + "The target has the Unconscious condition for 10 minutes. This effect ends for the target if it takes damage or a creature within 5 feet of it takes an action to wake it.",
  {a: save(18, ["con"], {_id: "actfirst", name: "1st Save", activation: {type: "action", override: false}, effects: [{_id: "incapacitated000"}]}),
    b: save(18, ["con"], {_id: "actsecond", name: "2nd Save", activation: {type: "action", override: false}, effects: [{_id: "unconscious00000"}]})},
  [{_id: "incapacitated000", name: "Incapacitated", statuses: ["incapacitated"]}, {_id: "unconscious00000", name: "Unconscious", statuses: ["unconscious"]}]);
  assert.equal(items.length, 1, "the second save is no Action");
  const {effects: [row, ...others]} = items[0].system.definition;
  assert.deepEqual([row.conditionId, row.metadata.endsWhen, others], ["incapacitated", undefined, []]);
  assert.deepEqual(row.metadata.repeatSave.failed[0].metadata, {endsWhen: ["damaged"], escapeDC: "none", escapeByOthers: "only"}, "damage or a shake wakes the sleeper");
  valid(items[0].system.definition);
});

test("AC against a hit, a teleport and a condition around the landing are three steps, the AC its own creature's", () => {
  const text = "Trigger: The lord is hit by an attack roll. Response: The lord adds 2 to its AC against the attack, possibly causing the attack to miss, and the lord teleports up to 60 ft. "
    + "to an unoccupied space it can see. Each creature of its choice that it can see within 5 ft. of its destination space has the Blinded condition until the end of the lord's next turn.";
  assertReads(hitTeleport, {reads: [{text, expected: {ac: 2, teleport: 60, around: 5, conditionId: "blinded", duration: untilTurn("sourceTurnEnd")}}],
    misses: [{name: "a Parry", text: "Trigger: The lord is hit by an attack roll. Response: The lord adds 2 to its AC against the attack, possibly causing the attack to miss."},
      {name: "no time for the condition", text: text.replace(" until the end of the lord's next turn", "")}]});
  const items = hitItem("Whirl", text, {a: activity("utility", {activation: {type: "reaction", override: false}, effects: [{_id: "acbonus000000000"}, {_id: "blinded000000000"}],
    target: {override: false, template: {type: "circle", size: "5", units: "ft"}, affects: {type: "self"}}})},
  [{_id: "acbonus000000000", name: "+2 AC", statuses: [], system: {changes: [{key: "system.attributes.ac.bonus", value: 2, type: "add"}]}}, {_id: "blinded000000000", name: "Blinded", statuses: ["blinded"]}]);
  const [answer, teleport, landing] = items.map(item => item.system.definition);
  assert.deepEqual([answer.targeting, answer.configuration, answer.effects.map(effect => [effect.endsWhen, effect.ruleElements[0].data.value])], [{type: "self"}, undefined, [["attacked", 2]]]);
  assert.equal(triggers(items[0])[0].data.event, "attack.hit");
  assert.deepEqual([answer.restores[0].resourceId, teleport.restores[0].resourceId], [teleport.costs.allOf[0].capability, landing.costs.allOf[0].capability], "each step pays for the next");
  assert.deepEqual([teleport.teleport, landing.targeting.type, landing.effects[0].conditionId], [{distance: 60}, "area", "blinded"]);
  for ( const definition of [answer, teleport, landing] ) valid(definition);
});
