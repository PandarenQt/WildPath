import {test} from "node:test";
import assert from "node:assert/strict";
import {convertItem, hitPointBands, saveOutOf} from "../scripts/content/dnd5e-to-wildpath.mjs";
import {validateActionDefinition} from "../module/helpers/action-definitions.mjs";
import {effectEntrySkip, resolveActionDamage} from "../module/resolvers/action-resolver.mjs";
import {executeStagedActionResolution} from "../module/resolvers/action-pipeline-resolver.mjs";
import {createTestDocumentPersistenceAdapter} from "./fixtures/test-persistence-adapter.mjs";
import {assertReads} from "./fixtures/converter-reads.mjs";

// What a text gives by its target's current Hit Points, and the repeated saves worded in other ways. Synthetic documents
// in dnd5e 6.x's shape (mechanics only); the wording is the SRD's.
const SRD = {license: "CC-BY-4.0", rules: "2024"};
const effect = (id, name, statuses, data={}) => ({_id: id, name, statuses, changes: [], duration: {}, description: "", ...data});
const activity = (type, effects, data={}) => ({_id: `act${type}`, type, sort: 0, activation: {type: "action", override: false}, range: {override: false, units: "ft", value: "30"},
  target: {override: false, template: {}, affects: {type: "creature", ...(data.chosen ? {} : {count: "1"})}}, effects: effects.map(({_id}) => ({_id})), consumption: {targets: []}, ...data});
const SAVE = {save: {ability: ["con"], dc: {calculation: "", formula: "15"}}, damage: {parts: [], onSave: "none"}};
const PARTS = {damage: {parts: [{number: 4, denomination: 8, types: ["psychic"], custom: {enabled: false}}], onSave: "none"}};
const document = (type, text, action, effects=[]) => ({_id: "testBands0000001", name: "Test Word", type, img: "icons/svg/item-bag.svg", effects,
  system: {source: SRD, level: 8, properties: ["vocal"], description: {value: `<p>${text}</p>`}, activities: {a: action}}});
const convert = (doc, options={}) => {
  const {items, notes} = convertItem(doc, options);
  const definition = items.find(entry => entry.system.definition).system.definition;
  assert.deepEqual(validateActionDefinition(definition).errors, []);
  return {definition, notes, items};
};
// The conditions (or names) of the rows landing on a creature with that many Hit Points.
const landing = (definition, value) => definition.effects.filter(row =>
  !effectEntrySkip(row, {target: {id: "a"}}, null, () => ({actorSystem: {resources: {health: {value}}}}))).map(row => row.conditionId ?? row.name);
const asks = definition => (definition.configuration ?? []).some(choice => choice.id === "effect-choice");
const KILL = "If the target has 100 Hit Points or fewer, it dies. Otherwise, it takes 4d8 Psychic damage.";

test("hitPointBands reads one limit, what is above it, and a table's rows, and nothing else said of Hit Points", () => {
  assertReads(hitPointBands, {none: [],
    reads: [{text: KILL, expected: [{max: 100, conditions: ["dead"]}]},
      {text: "If the creature has 100 Hit Points or fewer, it dies. It otherwise takes 10 damage.", expected: [{max: 100, conditions: ["dead"]}]},
      {text: "If the target has 150 Hit Points or fewer, it has the &amp;Reference[Stunned apply=false] condition. Otherwise, its Speed is 0 until the start of your next turn.",
        expected: [{max: 150, conditions: ["stunned"]}, {min: 151, conditions: []}]},
      {text: "an effect based on its current Hit Points. 0–20 The target dies. 21–30 The target has the Blinded, Deafened, and Stunned conditions for 1 hour. 41–50 The target has the Deafened condition for 1 minute.",
        expected: [{max: 20, conditions: ["dead"]}, {min: 21, max: 30, conditions: ["blinded", "deafened", "stunned"]}, {min: 41, max: 50, conditions: ["deafened"]}]}],
    misses: [{text: "If the target has 25 Hit Points or fewer after taking this damage, it must succeed on a DC 15 Wisdom saving throw or be destroyed."},
      {text: "If the target has 20 Hit Points or fewer, it drops to 0 Hit Points."}, {text: "11–20 The target has the Deafened condition."}]});
});

test("Power Word Kill's wording kills at 100 Hit Points and only damages at 101", async () => {
  const {definition} = convert(document("spell", KILL, activity("damage", [], PARTS)));
  assert.deepEqual([100, 101].map(value => landing(definition, value)), [["dead"], []]);
  assert.equal(definition.effects[0].saveOutcomePolicy, undefined);
  const ward = {name: "Death Ward", mode: "set", hitPoints: 1, effectUuid: "Actor.orc.ActiveEffect.ward"};
  let records;
  const used = async (value, {durability=true, dealt=5, own: change={}}={}) => {
    const actor = {id: "orc", uuid: "Actor.orc", name: "Orc", type: "npc", system: {resources: {health: {value, max: 200}}, pools: []}, effects: [], statuses: new Set()};
    const source = {id: "mage", uuid: "Actor.mage", name: "Mage", type: "npc", system: {resources: {action: {value: 1, max: 1}}, pools: []}, effects: []};
    const {configuration: _slot, range: _range, ...own} = definition;
    const bare = {...own, damage: [{...definition.damage[0], expression: {type: "constant", value: dealt}}], ...change};
    const result = await executeStagedActionResolution({id: `resolution:kill-${value}`, actor: source, action: {id: bare.id, type: "action", name: "Kill",
      system: {definition: {...bare, targeting: {type: "single", required: true, count: 1}}}}, source: {actorId: "mage"},
    targets: [{id: "orc", actorId: "orc", disposition: "enemy"}], durability, targetActors: {"actor:orc": actor}, authority: true,
    persistencePort: createTestDocumentPersistenceAdapter()});
    assert.equal(result.ok, true, JSON.stringify(result.state?.errors ?? result));
    records = result.state.results.zeroHp;
    return [actor.system.resources.health.value, actor.effects.map(entry => entry.system.type)];
  };
  assert.deepEqual([await used(100), await used(101)], [[100, ["dead"]], [96, []]], "either, never both");
  // Its damage is for one above 100 only, so its dice are not asked for one it kills (no roll is answered here).
  assert.deepEqual(await used(100, {own: {damage: definition.damage}}), [100, ["dead"]]);
  // Death Ward: the death is negated, no damage is dealt, and the ward ends with its line on the card.
  const wards = {durability: {deathWardsByTarget: {orc: ward}, zeroHpByTarget: {orc: ward}}, dealt: 78};
  assert.deepEqual(await used(60, wards), [60, []]);
  assert.deepEqual(records.map(({name, kept, effectUuid}) => [name, kept, effectUuid]), [["Death Ward", true, ward.effectUuid]]);
  // One its Action's own damage spends first stops no death after it; one its damage does not spend is still used.
  const both = {own: {damage: [{...definition.damage[0], predicate: undefined, expression: {type: "constant", value: 20}}]}};
  assert.deepEqual([await used(15, {...wards, ...both}), records.length], [[1, ["dead"]], 1]);
  assert.deepEqual([await used(60, {...wards, ...both}), records.map(entry => entry.kept)], [[40, []], [true]]);
  const bow = convert(document("feat", KILL, activity("save", [], {...SAVE, ...PARTS})));
  assert.deepEqual([bow.definition.effects[0].saveOutcomePolicy, bow.notes], ["failure", []]);
});

test("Power Word Stun's wording: Stunned at 150 with its own repeated save, Speed 0 at 151, no choice", () => {
  const text = "If the target has 150 Hit Points or fewer, it has the &amp;Reference[Stunned apply=false] condition. Otherwise, its Speed is 0 until the start of your next turn. "
    + "The &amp;Reference[Stunned apply=false] target makes a [[/save ability=con dc=@attributes.spell.dc]] saving throw at the end of each of its turns, ending the condition on itself on a success.";
  const effects = [effect("stunnedEffect001", "Stunned", ["stunned"]), effect("stillEffect00001", "Still", [], {duration: {value: null, units: "rounds", expiry: "sourceStart"},
    changes: [{key: "system.attributes.movement.multiplier", value: "0", type: "override"}]})];
  const {definition} = convert(document("spell", text, activity("utility", effects), effects));
  assert.deepEqual([150, 151].map(value => landing(definition, value)), [["stunned"], ["Still"]]);
  assert.equal(asks(definition), false);
  const {timing, ability, dc} = definition.effects[0].metadata.repeatSave;
  assert.deepEqual([timing, ability, dc.valueExpression.terms.map(term => term.type)], ["turnEnd", "fortitude", ["constant", "proficiency-bonus", "spellcasting-modifier"]]);
  assert.equal(convert(document("spell", text, activity("utility", effects), effects), {spellDC: 16}).definition.effects[0].metadata.repeatSave.dc, 16, "a creature's own DC");
  assertReads(saveOutOf, {reads: [{text, expected: {conditionId: "stunned", timing: "turnEnd", ability: "fortitude"}}],
    misses: [{text: "A Restrained target makes another Constitution saving throw at the end of each of its turns. If it fails its saves three times, it is turned to stone."}]});
});

test("Divine Word's table: each row on its own Hit Points at both edges, on any creatures in range, no choice; a Fiend is sent home", () => {
  const text = "Each creature of your choice in range makes a Charisma saving throw. On a failed save, a target that has 50 Hit Points or fewer suffers an effect based on its current Hit Points. "
    + "Regardless of its Hit Points, a Celestial, a Fey, or a Fiend target that fails its save is forced back to its plane of origin. 0–20 The target dies. "
    + "21–30 The target has the Blinded, Deafened, and Stunned conditions for 1 hour. 31–40 The target has the Blinded and Deafened conditions for 10 minutes. 41–50 The target has the Deafened condition for 1 minute.";
  const effects = [effect("deathEffect00001", "Death", ["dead"]), effect("threeEffect00001", "Three", ["blinded", "deafened", "stunned"], {duration: {value: 3600, units: "seconds"}}),
    effect("twoEffect0000001", "Two", ["blinded", "deafened"], {duration: {value: 600, units: "seconds"}}), effect("oneEffect0000001", "One", ["deafened"], {duration: {value: 60, units: "seconds"}})];
  const {definition, notes} = convert(document("spell", text, activity("save", effects, {...SAVE, chosen: true}), effects));
  const bands = [["dead"], ["blinded", "deafened", "stunned"], ["blinded", "deafened"], ["deafened"], []];
  assert.deepEqual([0, 20, 21, 30, 31, 40, 41, 50, 51].map(value => landing(definition, value)), [0, 0, 1, 1, 2, 2, 3, 3, 4].map(index => bands[index]));
  assert.deepEqual([definition.targeting.type, definition.targeting.refinementPolicy, definition.range.normal.value, asks(definition)], ["multiple", {minSelections: 1}, 30, false]);
  assert.deepEqual(definition.effects.find(row => row.conditionId === "banished"), {id: "effect-8", type: "condition", conditionId: "banished",
    saveOutcomePolicy: "failure", predicate: {oneOf: {path: "actorSystem.details.type", values: ["celestial", "fey", "fiend"]}}}, "whatever its Hit Points");
  assert.deepEqual(notes, ["banished: a creature already on its plane of origin is sent off too (by hand)"]);
});

test("each creature of your choice you can see within range is several targets (Compulsion, Seeming, Rod of Rulership, Beacon of Hope); one creature is one", () => {
  const targeting = text => convert(document("spell", text, activity("save", [], {...SAVE, chosen: true}))).definition.targeting;
  for ( const text of ["Each creature of your choice that you can see within range must succeed on a Wisdom saving throw.",
    "You give an illusory appearance to each creature of your choice that you can see within range.",
    "Command obedience from each creature of your choice that you can see within 120 feet of yourself."] ) {
    const {type, refinementPolicy, eligible} = targeting(text);
    assert.deepEqual([type, refinementPolicy, eligible], ["multiple", {minSelections: 1}, {equals: {path: "seenBySource", value: true}}], text);
  }
  assert.equal(targeting("Choose any number of creatures within range. Each has Advantage.").type, "multiple");
  for ( const text of ["One creature of your choice that you can see within range makes a Wisdom saving throw.",
    "The target glows. Any number of creatures within range can see it."] ) assert.equal(targeting(text).type, "single", text);
});

test("a condition at 20 Hit Points or fewer comes with no damage, dealt from 21 up; at 20 or fewer it may drop to 0 instead", () => {
  const asleep = [effect("asleepEffect0001", "Asleep", ["unconscious"])];
  const night = convert(document("feat", "Failure: If the target has 20 Hit Points or fewer, it has the Unconscious condition for 1 hour. Otherwise, the target takes 18 damage.",
    activity("save", asleep, {...SAVE, ...PARTS}), asleep));
  assert.deepEqual([20, 21].map(value => landing(night.definition, value)), [["unconscious"], []]);
  assert.deepEqual([night.notes, night.definition.damage[0].predicate], [[], {atLeast: {path: "actorSystem.resources.health.value", value: 21}}]);
  const glare = convert(document("feat", "Failure: If the target has 20 Hit Points or fewer, it drops to 0 Hit Points. Otherwise, the target takes 13 damage.",
    activity("save", [], {...SAVE, ...PARTS})));
  assert.deepEqual([glare.definition.effects, glare.notes], [undefined, []]);
  // "It drops to 0": all its Hit Points and Temporary Hit Points, which nothing reduces; a success keeps it unhurt.
  const {damage} = glare.definition;
  const taken = (value, temp=0, success=false) => {
    const target = {id: "orc", actorId: "orc", tokenId: "orc-token"};
    const result = resolveActionDamage({damage: {components: damage.map(part => ({...part, amount: part.toZero ? 0 : 13})), saveOutcomePolicy: damage[0].saveOutcomePolicy},
      targetResolution: {ok: true, targets: [target], targetContexts: [{target}]}, saveResolution: {results: [{ok: true, target, success, outcome: success ? "success" : "failure"}]},
      actionContext: {}, stateOf: () => ({actorSystem: {resources: {health: {value, temp}}}})});
    return [result.results[0].total, result.results[0].components.some(part => part.unreducible && part.amount)];
  };
  assert.deepEqual([taken(21), taken(20), taken(20, 5), taken(20, 0, true)], [[13, false], [20, true], [25, true], [0, false]]);
});

test("repeated saves in other words: another save, each of the target's or creature's turns, and a minute over dnd5e's one round", () => {
  const blind = [effect("heldEffect000001", "Held", ["blinded"], {duration: {value: 1, units: "rounds", expiry: "turnStart"}})];
  const row = text => convert(document("feat", text, activity("save", blind, SAVE), blind)).definition.effects[0];
  const failed = "On a failed save, a creature has the Blinded condition for 1 minute.";
  for ( const said of ["A creature Blinded by this spell makes another [[/save ability=con format=long]] at the end of each of its turns, ending the effect on itself on a success.",
    "At the end of each of the target's turns, it repeats the save, ending the effect on itself on a success.",
    "At the end of each of the &amp;Reference[Blinded] creature's turns, the creature repeats the save, ending the effect on itself on a success.",
    "A creature that fails the save repeats it at the end of each of its turns, ending the effect on itself on a success."] ) {
    const {repeatSave, duration} = row(`${failed} ${said}`);
    assert.deepEqual([repeatSave, duration], ["turnEnd", {value: 1, units: "minutes"}], said);
  }
  // Flesh to Stone's counts its saves (one success does not end it), and a creature's own turn is not its target's.
  const counted = row(`${failed} A Restrained target makes another Constitution saving throw at the end of each of its turns. If it successfully saves against this spell three times, the spell ends.`);
  assert.deepEqual([counted.repeatSave, counted.metadata.repeatSave.successes, counted.duration.units], ["turnEnd", 3, "rounds"]);
  const aura = row(`${failed} At the end of each of the balor's turns, each creature repeats the save against its aura, ending it on a success.`);
  assert.deepEqual([aura.repeatSave, aura.duration.units], [undefined, "rounds"]);
});
