import {test} from "node:test";
import assert from "node:assert/strict";
import {validateActionDefinition} from "../module/helpers/action-definitions.mjs";
import {noteReason} from "../module/helpers/conversion-notes.mjs";
import {ruleIssues} from "../module/helpers/rule-builder.mjs";
import {convertItem, nameIndex} from "../scripts/content/dnd5e-to-wildpath.mjs";
import {clausesOf, READERS, readItemText} from "../scripts/content/item-text.mjs";
import {areaOf, conditionsOf, damageTypesOf, durationOf, saveOf} from "../scripts/content/item-text/parse.mjs";

// Made-up items and sentences.
const use = (id, name, type="action", {spend=0, own=null}={}) => ({_id: id, name, type: "utility", sort: 0, activation: {type, value: 1},
  consumption: {targets: spend ? [{type: "itemUses", target: "", value: String(spend)}] : own ? [{type: "activityUses", target: "", value: "1"}] : []},
  uses: own ? {spent: 0, max: own, recovery: [{period: "dawn", type: "recoverAll"}]} : {spent: 0, max: "", recovery: []}, duration: {units: "inst"},
  target: {template: {}, affects: {type: "self"}}, range: {units: "self"}, roll: {}});
const strike = {_id: "strike0000000000", name: "", type: "attack", activation: {type: "action", value: 1}, consumption: {targets: []}, attack: {type: {value: "melee", classification: "weapon"}},
  damage: {includeBase: true, parts: []}, target: {template: {}, affects: {}}, range: {}, uses: {}, duration: {}};
function thing(html, {type="equipment", activities=[], charges="", name="Test Thing"}={}) {
  return {_id: "testthing0000000", name, type, img: "icons/svg/item-bag.svg", effects: [], flags: {}, system: {
    description: {value: html}, source: {book: "Test Book", rules: "2014"}, quantity: 1, weight: {value: 1, units: "lb"}, price: {value: 0, denomination: "gp"}, properties: ["mgc"], attunement: "",
    uses: {spent: 0, max: charges, recovery: charges ? [{period: "dawn", type: "recoverAll"}] : []}, activities: Object.fromEntries(activities.map(entry => [entry._id, entry])),
    ...(type === "weapon" ? {type: {value: "martialM", baseItem: "longsword"}, proficient: null, range: {units: "ft"}, damage: {base: {number: 1, denomination: 8, types: ["slashing"], bonus: ""}, versatile: {}}}
      : {type: {value: "trinket"}})}};
}
/** `blind`: converted without its text, for uses whose simplest wording convertItem reads itself. */
function read(html, {blind=false, ...options}={}) {
  const document = thing(html, options);
  const converted = convertItem(blind ? thing("", options) : document, {names: nameIndex([document]), licensed: () => true, book: "Test Book"});
  assert.equal(converted.ok, true);
  if ( blind ) for ( const item of converted.items ) item.system.description = html;
  const before = structuredClone(converted.items);
  const result = readItemText(document, converted);
  for ( const item of result.items ) {
    assert.deepEqual(ruleIssues(item.system.ruleElements ?? []), [], item.name);
    if ( item.type === "action" ) assert.equal(validateActionDefinition(item.system.definition).ok, true, item.name);
  }
  const of = items => ({gear: items.find(item => item.type === "gear"), actions: items.filter(item => item.type === "action")});
  return {...of(result.items), before: of(before), result, clauses: result.clauses};
}
const notes = item => item.flags.wildpath.conversion.notes;
const manual = item => notes(item).some(note => note.startsWith("not automated"));
const texts = item => notes(item).filter(note => note.startsWith("text: "));
const rules = (item, type) => (item?.system.ruleElements ?? []).filter(rule => rule.type === type).map(rule => rule.data);
/** What a reader makes of clause text on its own. */
const reader = id => Object.values(READERS).flat().find(entry => entry.id === id);

test("a text is cut into its own properties, its type line and its flavour left out", () => {
  const clauses = clausesOf(`<p><em>Wondrous item, rare (requires attunement)</em></p><p>This lamp is made of green tin.</p>
    <p>While holding the lamp, you have resistance to cold damage and can use an action to teleport up to 30 feet to an unoccupied space you can see.</p>
    <p><strong>Snap.</strong> When a creature within 5 feet of you hits you, you can use your reaction to snarl. This property can't be used again until the next dawn.</p>
    <p><strong>Curse.</strong> You have disadvantage on Wisdom saving throws.</p>`);
  assert.deepEqual(clauses.map(({property, kind, offered, cost}) => [property, kind, offered, cost ?? null]),
    [["", "passive", true, null], ["", "activated", true, "action"], ["Snap", "triggered", true, "reaction"], ["Curse", "passive", false, null]]);
  assert.equal(clauses[0].text, "you have resistance to cold damage");
  assert.equal(clauses[1].outcome, "teleport up to 30 feet to an unoccupied space you can see.");
  assert.equal(clauses[2].limit.max, "1");
});

test("the shared phrases are read whole or not at all", () => {
  assert.deepEqual(damageTypesOf("cold, fire, or lightning"), ["cold", "fire", "lightning"]);
  assert.equal(damageTypesOf("cold and silly"), null);
  assert.deepEqual(conditionsOf("charmed or frightened"), ["charmed", "frightened"]);
  assert.deepEqual(durationOf("for up to 10 minutes"), {value: 10, units: "minutes"});
  assert.equal(durationOf("until the end of your next turn").expiry, "sourceTurnEnd");
  assert.equal(durationOf("until it rains"), null);
  assert.deepEqual(saveOf("must make a DC 15 Wisdom saving throw").save, {ability: "wits", dc: {value: 15}});
  assert.equal(saveOf("a DC 15 Strength or Dexterity saving throw"), null);
  assert.equal(areaOf("each creature in a 20-foot-radius sphere centered on a point within 60 feet of you").targeting.type, "area");
  assert.equal(areaOf("a nice view"), null);
});

test("defenses, roll modes and movement become the gear's rules", () => {
  const {gear} = read("<p>While wearing this hat, you have resistance to cold and fire damage and can't be charmed. In addition, you have advantage on Dexterity (Stealth) checks. You gain a climbing speed equal to your walking speed.</p>");
  assert.deepEqual(rules(gear, "GrantResistance"), [{damageTypes: ["cold", "fire"]}]);
  assert.deepEqual(rules(gear, "ConditionImmunity"), [{conditions: ["charmed"]}]);
  assert.deepEqual(rules(gear, "RollMode"), [{domains: ["check.stealth"], mode: "advantage"}]);
  assert.equal(rules(gear, "GrantMovement")[0].mode, "climb");
  assert.deepEqual(texts(gear), []);
});

test("a passive with any condition or limit is left by hand", () => {
  for ( const text of ["While wearing this hat in sunlight, you have resistance to cold damage.", "You have resistance to cold damage while you are below half your hit points.",
    "You have advantage on Dexterity (Stealth) checks made in forests.", "While wearing this hat, you have resistance to cold damage for 1 minute.",
    "You are immune to poison.", "You have advantage on saving throws against charms cast by fey.",
    "<strong>Winter Form.</strong> You have resistance to cold damage.", "<strong>Curse.</strong> While wearing this hat, you have resistance to cold damage."] ) {
    const {gear, before} = read(`<p>${text}</p>`);
    assert.deepEqual(gear, before.gear, text);
  }
});

test("what the item gives already is not given twice", () => {
  const document = thing("<p>While wearing this hat, you have resistance to cold and fire damage.</p>");
  const converted = convertItem(document, {names: nameIndex([document]), licensed: () => true, book: "Test Book"});
  const gear = converted.items.find(item => item.type === "gear");
  gear.system.ruleElements = [{schemaVersion: 1, id: "own", type: "GrantResistance", data: {damageTypes: ["cold"]}}];
  readItemText(document, converted);
  assert.deepEqual(rules(gear, "GrantResistance"), [{damageTypes: ["cold"]}, {damageTypes: ["fire"]}]);
  assert.equal(new Set(gear.system.ruleElements.map(rule => rule.id)).size, 2);
});

test("a weapon that gives its holder something becomes gear with its Actions", () => {
  const {gear, actions} = read("<p>While holding this sword, you have resistance to cold damage.</p>", {type: "weapon", activities: [strike]});
  assert.deepEqual(rules(gear, "GrantResistance"), [{damageTypes: ["cold"]}]);
  assert.deepEqual(gear.flags.wildpath.grants, actions.map(action => action._id));
});

test("a use's words fill its own by-hand Action: cost, id and pool stay", () => {
  const {actions: [action], before, gear} = read("<p>The hat has 3 charges and regains all expended charges daily at dawn. While wearing it, you can use a bonus action to expend 1 charge to teleport up to 30 feet to an unoccupied space you can see.</p>",
    {blind: true, charges: "3", activities: [use("blink00000000000", "Blink", "bonus", {spend: 1})]});
  assert.equal(manual(before.actions[0]), true);
  assert.equal(manual(action), false);
  assert.equal(manual(gear), false);
  assert.deepEqual(action.system.definition.teleport, {distance: 30});
  assert.deepEqual([action._id, action.system.definition.id, action.system.definition.costs], [before.actions[0]._id, before.actions[0].system.definition.id, before.actions[0].system.definition.costs]);
  assert.deepEqual(rules(gear, "GrantResource"), rules(before.gear, "GrantResource"));
});

test("a benefit for a while is an effect, and what is left is named", () => {
  const {actions: [action], gear} = read("<p>You can use an action to become invisible for 1 minute. The effect ends if you attack or cast a spell. You can't speak while hidden in this way.</p>",
    {blind: true, activities: [use("veil000000000000", "Veil")]});
  const [effect] = action.system.definition.effects;
  assert.deepEqual([effect.conditionId, effect.duration, effect.metadata.endsWhen], ["invisible", {value: 1, units: "minutes"}, ["attacks", {when: "acts", actions: {tagsAny: ["cast"]}}]]);
  assert.deepEqual(texts(action), ["text: You can't speak while hidden in this way. (by hand)"]);
  assert.deepEqual(texts(gear), texts(action));
  assert.equal(noteReason(texts(action)[0]), "text: what else its text says (by hand)");

  const {actions: [ward]} = read("<p>You can use an action to gain resistance to fire damage for 1 hour.</p>", {blind: true, activities: [use("ward000000000000", "Ward")]});
  assert.deepEqual(rules({system: ward.system.definition.effects[0]}, "GrantResistance"), [{damageTypes: ["fire"]}]);
});

test("a use limit its Action has no pool for is noted", () => {
  const text = "<p>You can use an action to become invisible for 1 minute. This property can't be used again until the next dawn.</p>";
  assert.deepEqual(texts(read(text, {blind: true, activities: [use("veil000000000000", "Veil")]}).actions[0]), ["text: used 1 time until the next dawn (by hand)"]);
  assert.deepEqual(texts(read(text, {blind: true, activities: [use("veil000000000000", "Veil", "action", {own: "1"})]}).actions[0]), []);
});

test("an Action whose words can't be told apart, or cost something else, stays by hand", () => {
  const text = "<p>You can use an action to teleport up to 30 feet to an unoccupied space you can see.</p>";
  for ( const activities of [[use("one0000000000000", "First"), use("two0000000000000", "Second")], [use("one0000000000000", "First", "bonus")]] ) {
    const {actions, before} = read(text, {blind: true, activities});
    assert.deepEqual(actions, before.actions);
    assert.ok(actions.every(manual));
  }
});

test("a use with a condition or a target of its own is refused", () => {
  for ( const outcome of ["teleport up to 30 feet to an unoccupied space you can see that is in dim light", "teleport a willing creature up to 30 feet",
    "become invisible until you move", "become invisible for 1 minute or until you sing", "gain resistance to one damage type of your choice for 1 hour", "become invisible"] ) {
    const {actions, before} = read(`<p>You can use an action to ${outcome}.</p>`, {blind: true, activities: [use("use0000000000000", "Use")]});
    assert.deepEqual(actions, before.actions, outcome);
  }
});

test("a 20's extra damage and a hit's save are the weapon's own", () => {
  const {actions: [attack]} = read("<p>When you roll a 20 on an attack roll made with this weapon, the target takes an extra 2d6 fire damage.</p>", {type: "weapon", activities: [strike]});
  assert.deepEqual(rules(attack, "ExtraDamage").map(({damageType, natural}) => [damageType, natural]), [["fire", 20]]);

  const {actions: [stun]} = read("<p>When you hit a creature with this weapon, it must succeed on a DC 15 Wisdom saving throw or be frightened until the end of your next turn.</p>", {type: "weapon", activities: [strike]});
  const [trigger] = rules(stun, "Trigger");
  const tag = trigger.match.tagsAll.find(entry => entry.startsWith("hit:"));
  assert.ok(stun.system.definition.tags.includes(tag), "only this weapon's own hits");
  assert.deepEqual([trigger.event, trigger.policy, trigger.action.save, trigger.action.effects[0].conditionId], ["attack.hit", "always", {ability: "wits", dc: {value: 15}}, "frightened"]);
});

test("a triggered clause with more conditions than its reader knows is refused", () => {
  for ( const text of ["When you hit an evil-aligned creature with this weapon, it must succeed on a DC 15 Wisdom saving throw or be frightened until the end of your next turn.",
    "When you hit a creature with this weapon, it must succeed on a DC 15 Wisdom saving throw or be frightened.",
    "When you hit a creature with this weapon, it must succeed on a DC 15 Wisdom saving throw or be frightened for 1 minute if it is Large or smaller.",
    "Once per day when you hit a creature with this weapon, it must succeed on a DC 15 Wisdom saving throw or be knocked prone."] ) {
    const {actions, before} = read(`<p>${text}</p>`, {type: "weapon", activities: [strike]});
    assert.deepEqual(actions, before.actions, text);
  }
});

test("a reaction that reduces damage makes its by-hand Action that reaction", () => {
  const {actions: [action], before} = read("<p>When you take fire damage, you can use your reaction to reduce the damage by 1d10 + 4.</p>", {blind: true, activities: [use("ward000000000000", "Ward", "reaction")]});
  assert.equal(manual(action), false);
  assert.deepEqual(action.system.definition.costs, before.actions[0].system.definition.costs);
  assert.equal(action.system.definition.rider.reduceDamage.bonus.value, 4);
  assert.deepEqual(rules(action, "Trigger").map(({event, match}) => [event, match.tagsAny]), [["damage.applied", ["damage:fire"]]]);
  assert.equal(reader("reduce-damage").read({cost: "reaction", said: "When you take fire damage from a trap, you can use your reaction to reduce the damage by 1d10."}), null);
});
