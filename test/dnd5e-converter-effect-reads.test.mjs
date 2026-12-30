import {test} from "node:test";
import assert from "node:assert/strict";
import {castOnHit, compelRules, convertItem, corpseEscape, damageTakenRider, droppedStable, elapsedSave, heldDeathHeal, sentToDemiplane,
  sharedBonusAura, summonDamageTypes, summonMarkDamage, withLongUses, readConditionGainedRoll} from "../scripts/content/dnd5e-to-wildpath.mjs";
import {assertReads, SRD, id, valid} from "./fixtures/converter-reads.mjs";
import {packed, srdItem} from "./fixtures/packed.mjs";
import {answerRoll, rollReply} from "./fixtures/roll-reply.mjs";
import {planStagedActionResolution} from "../module/resolvers/action-pipeline-resolver.mjs";
import {commitConditionEffectMutationPlan} from "../module/resolvers/condition-effect-commit-resolver.mjs";
import {markedBy} from "../module/helpers/effect-sources.mjs";
import {unaffectingRule} from "../module/helpers/rule-elements.mjs";
import {damageIfItActs, extraWhenDamaged} from "../scripts/content/dnd5e-to-wildpath.mjs";

// Wave E C6a (srd-effect-reads R1-R4, R6-R9): what an effect does after it lands, read from wording.
// Synthetic documents in dnd5e 6.x's shape (mechanics only); the wording is the SRD's.
const activity = (_id, type, data={}) => ({_id, type, sort: 0, activation: {type: "", override: false, condition: ""},
  range: {units: "self", override: false}, target: {override: false, prompt: true, template: {}, affects: {}}, effects: [],
  consumption: {targets: []}, duration: {units: "inst", override: false}, ...data});
const effect = (_id, name, statuses=[], duration={}) => ({_id, name, statuses, changes: [], duration, transfer: false});
const SPELL_SAVE = {ability: "con", dc: {calculation: "spellcasting", formula: ""}};
const spell = (name, text, activities, effects=[], system={}) => convertItem({_id: id(name), name, type: "spell",
  img: "icons/svg/fire.svg", effects, system: {source: SRD, identifier: name.toLowerCase().replace(/\W+/g, "-"), level: 1, school: "evo",
    properties: ["vocal"], preparation: {mode: "prepared"}, activation: {type: "bonus", condition: ""}, duration: {value: "1", units: "minute"},
    range: {units: "self"}, target: {affects: {type: ""}, template: {}}, description: {value: text}, activities, ...system}});
const feat = (name, text, activities, effects=[], options={}) => convertItem({_id: id(name), name, type: "feat", img: "icons/svg/item-bag.svg",
  effects, system: {source: SRD, identifier: name.toLowerCase().replace(/\W+/g, "-"), type: {value: "monster"}, description: {value: text},
    activities}}, {creature: CREATURE, ...options});
// What a stat block's Items read of their creature (convertActor's creature).
const CREATURE = {name: "Monster", itemNames: {}, modifier: () => 3, proficiency: 3, challenge: 5, passive: () => 10};
const d6 = (types, number=1) => ({parts: [{number, denomination: 6, bonus: "", types, custom: {enabled: false, formula: ""},
  scaling: {mode: "whole", number: 1, formula: ""}}]});

const SEARING = "<p>As you hit the target, it takes an extra 1d6 Fire damage from the attack. At the start of each of its turns until the"
  + " spell ends, the target takes 1d6 Fire damage and then makes a Constitution saving throw. On a failed save, the spell continues. On a"
  + " successful save, the spell ends.</p>";
const AFTER_HIT = {type: "bonus", condition: "immediately after hitting a target with a Melee weapon or an Unarmed Strike"};

test("R1+R2: Searing Smite's Seared is on the creature hit, burning at each turn start, then saved against at the caster's DC", () => {
  const result = spell("Searing Smite", SEARING, {
    s: activity("actturnsave00000", "save", {name: "Start of Turn Save", activation: {type: "action", override: false}, save: SPELL_SAVE,
      damage: {...d6(["fire"]), onSave: "full"}, consumption: {targets: [], spellSlot: false}}),
    d: activity("actdamage0000000", "damage", {name: "Damage", activation: {type: "action", override: false}, damage: d6(["fire"]),
      effects: [{_id: "effseared0000000"}], consumption: {targets: [], spellSlot: true}})},
  [effect("effseared0000000", "Seared", [], {value: 60, units: "seconds", expiry: "turnStart"})], {activation: AFTER_HIT});
  assert.deepEqual(result.items.map(item => item.name), ["Searing Smite (Damage)"], "the Start of Turn Save is its effect's, no Action");
  const {definition} = result.items[0].system;
  assert.deepEqual([definition.range, definition.targeting], [{type: "special"}, {type: "single", required: true, count: 1}],
    "the creature hit, not the caster");
  const [seared] = definition.effects;
  assert.deepEqual(seared.metadata.repeatSave, {timing: "turnStart", ability: "fortitude", dc: {valueExpression: {type: "add",
    terms: [{type: "constant", value: 8}, {type: "proficiency-bonus"}, {type: "spellcasting-modifier"}]}}});
  const [burn] = seared.ruleElements;
  assert.deepEqual([burn.type, burn.data.event, burn.data.action.damage[0].damageType, burn.data.action.damage[0].expression.key],
    ["Trigger", "turn.started", "fire", {type: "constant", value: "{{spell-slot}}"}]);
  assert.deepEqual(burn.data.action.damage[0].expression.rows["3"], {type: "dice", number: 3, faces: 6}, "1d6 more per slot level");
  assert.ok(definition.configuration[0].effects.some(entry => entry.type === "bindChoice"), "the slot reaches its turn damage");
  assert.deepEqual(result.notes, [], "no marker note");
  valid(definition);

  // The save sorted after its effect's activity is skipped too.
  const later = spell("Searing Smite", SEARING, {
    d: activity("actdamage0000000", "damage", {name: "Damage", sort: 0, activation: {type: "action", override: false}, damage: d6(["fire"]),
      effects: [{_id: "effseared0000000"}], consumption: {targets: [], spellSlot: true}}),
    s: activity("actturnsave00000", "save", {name: "Start of Turn Save", sort: 1, activation: {type: "action", override: false},
      save: SPELL_SAVE, damage: {...d6(["fire"]), onSave: "full"}, consumption: {targets: [], spellSlot: false}})},
  [effect("effseared0000000", "Seared", [], {value: 60, units: "seconds", expiry: "turnStart"})], {activation: AFTER_HIT});
  assert.deepEqual(later.items.map(item => item.name), ["Searing Smite (Damage)"], "in either activity order");

  // Without "On a successful save, the spell ends" the save stays its own Action and the marker its note.
  const unread = spell("Searing Smite", SEARING.replace(" On a successful save, the spell ends.", ""), {
    s: activity("actturnsave00000", "save", {name: "Start of Turn Save", activation: {type: "action", override: false}, save: SPELL_SAVE,
      damage: {...d6(["fire"]), onSave: "full"}}),
    d: activity("actdamage0000000", "damage", {name: "Damage", activation: {type: "action", override: false}, damage: d6(["fire"]),
      effects: [{_id: "effseared0000000"}]})}, [effect("effseared0000000", "Seared")], {activation: AFTER_HIT});
  assert.equal(unread.items.length, 2);
  assert.ok(unread.notes.some(note => note.startsWith("effect: \"Seared\" marks its creature only")));
});

test("R1: a spell cast immediately after hitting a creature targets it (Ensnaring Strike); one with another condition stays on itself", () => {
  const strike = condition => spell("Ensnaring Strike", "<p>As you hit the target, grasping vines appear on it.</p>", {
    s: activity("actsave000000000", "save", {save: {ability: "str", dc: {calculation: "spellcasting", formula: ""}}, damage: d6(["piercing"])})},
  [], {activation: {type: "bonus", condition}}).items[0].system.definition;
  assert.deepEqual(strike("Immediately after hitting a creature with a weapon").targeting, {type: "single", required: true, count: 1});
  assert.deepEqual(strike("when you take the Attack action").targeting, {type: "self"});
});

test("a spell cast immediately after hitting is offered on that hit: a Melee weapon or an Unarmed Strike, or any weapon (castOnHit)", () => {
  const hit = match => ({event: "attack.hit", match: {phase: "interrupt", sourceTokenId: "{self}", ...match}});
  assertReads(castOnHit, {
    reads: [
      {text: "immediately after hitting a target with a Melee weapon or an Unarmed Strike", expected: hit({tagsAll: ["melee"], notTagsAny: ["spell"]})},
      {text: "Immediately after hitting a creature with a weapon", expected: hit({tagsAll: ["weapon"], notTagsAny: ["unarmed"]})}],
    misses: [{name: "no hit", text: "when you take the Attack action"}, {name: "a narrower hit", text: "immediately after hitting a creature with a weapon you threw"},
      {name: "the hit's time only", text: "immediately after hitting a creature"}]});
  const strike = spell("Ensnaring Strike", "<p>As you hit the target, grasping vines appear on it.</p>", {
    s: activity("actsave000000000", "save", {save: {ability: "str", dc: {calculation: "spellcasting", formula: ""}}, damage: d6(["piercing"])})},
  [], {activation: {type: "bonus", condition: "Immediately after hitting a creature with a weapon"}}).items[0].system;
  assert.deepEqual(strike.ruleElements.find(rule => rule.type === "Trigger").data, {kind: "reaction", ...hit({tagsAll: ["weapon"], notTagsAny: ["unarmed"]}), ownTurn: true},
    "a Bonus Action, so not on an Opportunity Attack's hit");
  assert.ok(!strike.definition.tags.includes("smite"), "only Divine Smite takes Paladin's Smite's free cast");
});

const HORNED = "<p><em>Dexterity Saving Throw:</em> DC 17, one creature the devil can see within 10 feet.</p><p><em>Failure:</em> 10 (1d8 + 5)"
  + " Necrotic damage, and the target receives an infernal wound if it doesn't have one. While wounded, the target loses 10 (3d6) Hit"
  + " Points at the start of each of its turns. The wound closes after 1 minute.</p>";
const tail = duration => ({
  s: activity("acttailsave00000", "save", {activation: {type: "action", override: false}, range: {units: "ft", value: "10", override: false},
    target: {override: false, template: {}, affects: {type: "creature", count: "1"}}, save: {ability: ["dex"], dc: {calculation: "", formula: "17"}},
    damage: {...d6(["necrotic"]), onSave: "none"}, duration}),
  d: activity("acttaildamage000", "damage", {name: "Target: HP Loss", damage: d6([], 3)})});

test("R3: a damaging save's lasting wound (Horned Devil's Infernal Tail) keeps its damage and gets the wound's turn damage", () => {
  const result = feat("Infernal Tail", HORNED, tail({units: "minute", value: "1", override: false}));
  const [action] = result.items.filter(item => item.type === "action");
  const {definition} = action.system;
  assert.deepEqual(definition.damage.map(part => part.damageType), ["necrotic"]);
  const [wound] = definition.effects;
  assert.deepEqual([wound.type, wound.saveOutcomePolicy, wound.duration, wound.ruleElements[0].data.event,
    wound.ruleElements[0].data.action.damage[0].damageType], ["effect", "failure", {value: 1, units: "minutes"}, "turn.started", "untyped"]);
  assert.deepEqual(result.items.length, 1, "its HP Loss is the wound's");
  assert.ok(result.notes.includes("save: what ends its wound early (its text) is by hand"));
  valid(definition);
  // An instantaneous save gives no wound, and its HP Loss stays a passive note.
  const instant = feat("Infernal Tail", HORNED, tail({units: "inst", override: false}));
  assert.equal(instant.items[0].system.definition.effects, undefined);
  assert.ok(instant.notes.some(note => note.startsWith("\"Target: HP Loss\" is passive")));
});

const OTYUGH = "<p>Melee Attack Roll: +6, reach 10 ft. 12 (2d8 + 3) Piercing damage, and the target has the &amp;Reference[Poisoned"
  + " apply=false] condition. Whenever the Poisoned target finishes a Long Rest, it is subjected to the following effect.</p><p><em>Constitution"
  + " Saving Throw:</em> DC 15.</p><p><em>Failure:</em> The target's Hit Point maximum decreases by [[/damage 1d10 average]] and doesn't return"
  + " to normal until the Poisoned condition ends on the target.</p><p><em>Success:</em> The Poisoned condition ends.</p>";
const bite = text => convertItem({_id: id("Bite"), name: "Bite", type: "weapon", img: "icons/svg/item-bag.svg",
  effects: [effect("effpoisoned00000", "Poisoned", ["poisoned"])], system: {source: SRD, identifier: "bite", type: {value: "natural"},
    description: {value: text}, damage: {base: {number: 2, denomination: 8, types: ["piercing"], bonus: ""}}, activities: {
      a: activity("actattack0000000", "attack", {activation: {type: "action", override: false}, attack: {type: {value: "melee"}},
        effects: [{_id: "effpoisoned00000"}]}),
      s: activity("actrestsave00000", "save", {activation: {type: "special", override: false, condition: "Whenever the Poisoned target finishes a Long Rest"},
        save: {ability: ["con"], dc: {calculation: "", formula: "15"}}, damage: {parts: [{number: 1, denomination: 10, bonus: "", types: []}],
          onSave: "none"}})}}}, {creature: CREATURE});

test("R4: a save at each Long Rest while Poisoned (an Otyugh's Bite) is a companion of that condition: a drain on failure, the cure on success", () => {
  const result = bite(OTYUGH);
  assert.equal(result.items.length, 1, "the rest save is no Action");
  const {definition} = result.items[0].system;
  const [poisoned, companion] = definition.effects;
  assert.deepEqual([poisoned.conditionId, companion.type, definition.effects.length], ["poisoned", "effect", 2],
    "a rest save's Action is not the save, so no drain gated on its condition joins it");
  const [rule] = companion.ruleElements;
  assert.deepEqual([rule.data.event, rule.data.predicate], ["rest.completed", {all: [{equals: {path: "event.data.restType", value: "longRest"}},
    {hasCondition: "poisoned"}]}]);
  const {save, targeting, effects} = rule.data.action;
  assert.deepEqual([save, targeting], [{ability: "fortitude", dc: {value: 15}}, {type: "self"}]);
  assert.deepEqual([effects[0].amount, effects[0].saveOutcomePolicy, effects[0].ruleElements[0].predicate],
    [{formula: "1d10"}, "failure", {hasCondition: "poisoned"}], "its maximum lowered only while Poisoned");
  assert.deepEqual(effects[1], {id: "effect-2", type: "condition", conditionId: "poisoned", levels: -1, saveOutcomePolicy: "success"});
  assert.deepEqual(result.notes, []);
  valid(definition);
  valid(rule.data.action);
  // Without its success sentence nothing is read, and the save keeps its note.
  const unread = bite(OTYUGH.replace("<p><em>Success:</em> The Poisoned condition ends.</p>", ""));
  assert.equal(unread.items[0].system.definition.effects.length, 1);
  assert.ok(unread.notes.some(note => note.includes("is passive or triggered")));
});

const DEATH_DOG = "<p>Melee Attack Roll: +4, reach 5 ft. Hit: 4 (1d4 + 2) Piercing damage. If the target is a creature, it is subjected to the"
  + " following effect.</p><p><em>Constitution Saving Throw</em>: DC 12.</p><p><em>First Failure</em>: The target has the Poisoned condition."
  + " While Poisoned, the target's Hit Point maximum doesn't return to normal when finishing a Long Rest, and it repeats the save every 24"
  + " hours that elapse, ending the effect on itself on a success.</p><p><em>Subsequent Failures</em>: The Poisoned target's Hit Point"
  + " maximum decreases by 5 (1d10).</p>";
const dogBite = text => convertItem({_id: id("Bite"), name: "Bite", type: "weapon", img: "icons/svg/item-bag.svg",
  effects: [effect("effpoisoned00000", "Poisoned", ["poisoned"])], system: {source: SRD, identifier: "bite", type: {value: "natural"},
    description: {value: text}, damage: {base: {number: 1, denomination: 4, types: ["piercing"], bonus: ""}}, activities: {
      a: activity("actattack0000000", "attack", {activation: {type: "action", override: false}, attack: {type: {value: "melee"}},
        damage: {includeBase: true, parts: []}}),
      s: activity("actsave000000000", "save", {activation: {type: "action", override: false}, save: {ability: ["con"],
        dc: {calculation: "", formula: "12"}}, effects: [{_id: "effpoisoned00000"}]}),
      u: activity("actmaxhp00000000", "utility", {name: "Max HP Decrease", activation: {type: "action", override: false},
        roll: {prompt: true, visible: true, name: "Max HP Decrease", formula: "1d10"}})}}}, {creature: CREATURE});

test("Pale Tincture: its save again every 24 hours until seven successes, 1d6 on each failure, gone with Poisoned", () => {
  const {effects} = srdItem("pale-tincture-dmgPaleTincture0").system.definition;
  const [poisoned, poison] = effects;
  assert.deepEqual([poisoned.conditionId, poisoned.metadata.endsWhen, poison.metadata.endsWhen], ["poisoned", [{when: "statusEnds", status: "pale-tincture"}],
    [{when: "statusEnds", status: "poisoned"}]]);
  assert.deepEqual([poison.metadata.repeatSave.successes, poison.metadata.repeatSave.damage[0].expression], [7, {type: "dice", number: 1, faces: 6}]);
  const {every, action} = poison.ruleElements[0].data;
  assert.deepEqual([every, action.ends], [{value: 24, units: "hours"}, {statuses: ["pale-tincture"], instead: {repeatSave: true}}]);
});

test("R4: a save repeated every 24 hours while Poisoned (a Death Dog's Bite) is a time.elapsed companion; its drain roll is no Action", () => {
  assertReads(elapsedSave, {reads: [
    {name: "Death Dog", text: "While Poisoned, the target's Hit Point maximum doesn't return to normal when finishing a Long Rest, and it"
      + " repeats the save every 24 hours that elapse, ending the effect on itself on a success. Subsequent Failures: The Poisoned target's"
      + " Hit Point maximum decreases by 5 (1d10).", expected: {name: "Poisoned", every: {value: 24, units: "hours"}, formula: "1d10"}},
    {name: "a homebrew rot every 8 hours", text: "While Cursed, it repeats the save every 8 hours that elapse, ending the effect on itself"
      + " on a success. Its Hit Point maximum decreases by 7 (2d6).", expected: {name: "Cursed", every: {value: 8, units: "hours"}, formula: "2d6"}}
  ], misses: [
    {name: "a drain on a clock with no save (a Mummy's curse)", text: "While cursed, its Hit Point maximum decreases by 10 (3d6) every 24"
      + " hours that elapse."},
    {name: "a repeated save with no drain", text: "While Poisoned, it repeats the save every 24 hours that elapse, ending the effect on"
      + " itself on a success."},
    {name: "a repeat at a turn's end", text: "While Poisoned, it repeats the save at the end of each of its turns, ending the effect on"
      + " itself on a success. Its Hit Point maximum decreases by 5 (1d10)."}
  ]});
  const result = dogBite(DEATH_DOG);
  assert.deepEqual(result.items.map(item => item.name), ["Bite (attack)", "Bite (save)"], "the drain's roll is the repeat's, not an Action");
  const {definition} = result.items[1].system;
  const [poisoned, companion, subsequent] = definition.effects;
  assert.deepEqual([poisoned.conditionId, poisoned.metadata?.holdsRests], ["poisoned", ["resources.health.max"]]);
  // e64fe8f90's generic drain leaves the first failure's rows ungated (a new failure refreshes Poisoned beside the drain).
  assert.deepEqual([poisoned.predicate, companion.predicate], [undefined, undefined]);
  assert.deepEqual([subsequent.id, subsequent.amount, subsequent.saveOutcomePolicy, subsequent.restsLeft, subsequent.stack, subsequent.predicate],
    ["effect-3", {formula: "1d10"}, "failure", 1, "separate", {hasCondition: "poisoned"}]);
  const [rule] = companion.ruleElements;
  assert.deepEqual([rule.data.event, rule.data.every, rule.data.predicate], ["time.elapsed", {value: 24, units: "hours"}, {hasCondition: "poisoned"}]);
  const {save, effects} = rule.data.action;
  assert.deepEqual(save, {ability: "fortitude", dc: {value: 12}}, "the Bite's own save");
  assert.deepEqual([effects[0].amount, effects[0].saveOutcomePolicy, effects[0].restsLeft, effects[0].ruleElements[0].predicate],
    [{formula: "1d10"}, "failure", 1, undefined], "held through Long Rests while Poisoned, ended by the first after");
  assert.deepEqual(effects[1], {id: "effect-2", type: "condition", conditionId: "poisoned", levels: -1, saveOutcomePolicy: "success"});
  // "Subsequent Failures": the Bite's own failure drains too, but only a creature Poisoned before it (its row's predicate).
  assert.deepEqual([definition.effects.length, subsequent.id, subsequent.type, subsequent.amount, subsequent.saveOutcomePolicy,
    subsequent.restsLeft, subsequent.predicate], [3, "effect-3", "effect", {formula: "1d10"}, "failure", 1, {hasCondition: "poisoned"}]);
  assert.deepEqual(subsequent.ruleElements, effects[0].ruleElements, "the repeat's drain, held through Long Rests the same way");
  assert.deepEqual(result.notes, [], "nothing left by hand");
  valid(definition);
  // e64fe8f90 reads the drain from the repeat itself, not the "Subsequent Failures" wording, so a variant without it drains too.
  const plain = dogBite(DEATH_DOG.replace("<em>Subsequent Failures</em>: The Poisoned target's Hit Point maximum", "Its Hit Point maximum"));
  const plainEffects = plain.items[1].system.definition.effects;
  assert.deepEqual([plainEffects.length, plainEffects[0].predicate, plainEffects[2].predicate], [3, undefined, {hasCondition: "poisoned"}]);
  assert.deepEqual(plain.notes, []);
  valid(rule.data.action);
  // Without its repeat the save gives Poisoned alone, and its drain roll stays an Action of its own, noted.
  const unread = dogBite(DEATH_DOG.replace(", and it repeats the save every 24 hours that elapse, ending the effect on itself on a success", ""));
  assert.equal(unread.items.find(item => item.name === "Bite (save)").system.definition.effects.length, 1);
  assert.ok(unread.items.some(item => item.name === "Bite (Max HP Decrease)"));
  assert.ok(!unread.notes.some(note => note.includes("new failure while already")));
});

test("leftover effect-row-gates: damage dropping its target to 0 leaves it Stable, and the conditions named from there land only then", () => {
  assertReads(droppedStable, {reads: [
    {name: "Phase Spider", text: "Hit: 8 (1d10 + 3) Piercing plus 9 (2d8) Poison damage. If this damage reduces the target to 0 Hit Points,"
      + " the target becomes Stable, and it has the &amp;Reference[Poisoned apply=false] condition for 1 hour. While Poisoned, the target"
      + " also has the &amp;Reference[Paralyzed apply=false] condition.", expected: ["poisoned", "paralyzed"]},
    {name: "Vampire Familiar", text: "If the target is reduced to 0 Hit Points by this attack, the target becomes Stable but has the Poisoned"
      + " condition for 1 hour. While it has the Poisoned condition, the target has the Paralyzed condition.",
    expected: ["poisoned", "poisoned", "paralyzed"]},
    {name: "a homebrew drop with nothing more", text: "If this damage reduces the target to 0 Hit Points, the target becomes Stable.",
      expected: []}
  ], misses: [
    {name: "an outright kill", text: "If this damage reduces the target to 0 Hit Points, the target dies."},
    {name: "stable by a check", text: "A creature at 0 Hit Points that succeeds becomes Stable."}
  ]});
  const STING = "<p>Hit: 7 (1d8 + 3) Piercing damage. If the target is reduced to 0 Hit Points by this attack, the target becomes Stable"
    + " but has the Poisoned condition for 1 hour. While it has the Poisoned condition, the target has the Paralyzed condition.</p>";
  const sting = text => convertItem({_id: id("Sting"), name: "Sting", type: "weapon", img: "icons/svg/item-bag.svg",
    effects: [effect("effpoisoned00000", "Poisoned", ["poisoned"]), effect("effparalyzed0000", "Paralyzed", ["paralyzed"]),
      effect("effprone00000000", "Prone", ["prone"])],
    system: {source: SRD, identifier: "sting", type: {value: "natural"}, description: {value: text},
      damage: {base: {number: 1, denomination: 8, types: ["piercing"], bonus: ""}}, activities: {
        a: activity("actattack0000000", "attack", {activation: {type: "action", override: false}, attack: {type: {value: "melee"}},
          damage: {includeBase: true, parts: []}, effects: [{_id: "effpoisoned00000"}, {_id: "effparalyzed0000"}, {_id: "effprone00000000"}]})}}},
  {creature: CREATURE}).items[0].system.definition;
  const definition = sting(STING);
  assert.equal(definition.stableAtZero, true);
  assert.deepEqual(definition.effects.map(row => [row.conditionId, row.whenDropped]),
    [["poisoned", true], ["paralyzed", true], ["prone", undefined]], "a condition its sentence does not name lands on any hit");
  valid(definition);
  const unread = sting(STING.replace("the target becomes Stable but has", "the target has"));
  assert.equal(unread.stableAtZero, undefined);
  assert.ok(unread.effects.every(row => row.whenDropped === undefined));
});

// A book row (a Violet Fungus Necrohulk's Absorb Body) in synthetic words: the creature its save holds dying heals it.
const HOLD_TEXT = "<p>A creature that fails is pulled into the monster and held there, Restrained. When the held creature dies, the"
  + " monster regains 10 Hit Points.</p>";
const holdSave = activity("actholdsave00000", "save", {activation: {type: "bonus", override: false}, save: {ability: ["str"],
  dc: {calculation: "", formula: "14"}}, target: {override: false, template: {}, affects: {type: "creature", count: "1"}},
  effects: [{_id: "effheld000000000"}]});
const holdHeal = condition => activity("actholdheal00000", "heal", {activation: {type: "special", override: false, condition},
  target: {override: false, template: {}, affects: {type: "self"}}, healing: {number: null, denomination: 0, bonus: "10", types: ["healing"],
    custom: {enabled: false, formula: ""}, scaling: {number: 1}}});
const holdFeat = (condition, saves=true) => feat("Hold Body", HOLD_TEXT, {...(saves ? {s: holdSave} : {}), h: holdHeal(condition)},
  [effect("effheld000000000", "Held", ["restrained"])]);

test("heldDeathHeal: a passive heal on the death of the creature its save holds is an effect beside that condition, acting for its giver", () => {
  const document = {system: {activities: {s: holdSave}}};
  assertReads(condition => heldDeathHeal(document, holdHeal(condition)) || null, {reads: [
    {name: "grafted", text: "the target dies while grafted", expected: true},
    {name: "plain", text: "the target dies", expected: true}
  ], misses: [
    {name: "a rest", text: "the target finishes a Long Rest"},
    {name: "its own death", text: "the monster dies"},
    {name: "no condition", text: ""}
  ]});
  assert.equal(heldDeathHeal({system: {activities: {}}}, holdHeal("the target dies")), false, "no save holding anything");
  const result = holdFeat("the target dies while held");
  assert.equal(result.items.length, 1, "the heal is no Action");
  const {definition} = result.items[0].system;
  const [held, companion] = definition.effects;
  assert.deepEqual([held.conditionId, companion.type], ["restrained", "effect"]);
  const [rule] = companion.ruleElements;
  assert.deepEqual([rule.data.event, rule.data.actsFor, rule.data.predicate], ["creature.died", "giver", {hasCondition: "restrained"}]);
  assert.deepEqual([rule.data.action.targeting, rule.data.action.healing[0].expression], [{type: "self"}, {type: "constant", value: 10}]);
  assert.deepEqual(result.notes, []);
  valid(definition);
  valid(rule.data.action);
  // Another condition: the heal stays noted, no companion.
  const unread = holdFeat("the target finishes a Long Rest");
  assert.equal(unread.items[0].system.definition.effects.length, 1);
  assert.ok(unread.notes.some(note => note.includes("is passive or triggered")));
  // A save lasting a minute but giving no condition carries no companion: the heal stays noted, not dropped.
  const lasting = {...holdSave, effects: [], duration: {value: "1", units: "minute", override: true}};
  const bare = feat("Hold Body", HOLD_TEXT, {s: lasting, h: holdHeal("the target dies")}, []);
  assert.ok(bare.items.every(item => !JSON.stringify(item).includes("hold-body-held-death")));
  assert.ok(bare.notes.some(note => note.includes("is passive or triggered")), JSON.stringify(bare.notes));
});

const TOAD = "<p>The toad swallows a Medium or smaller target it is grappling.</p><p>While swallowed, the target isn't Grappled but has the"
  + " &amp;Reference[Blinded apply=false] and &amp;Reference[Restrained apply=false] conditions.</p><p>In addition, the target takes"
  + " [[/damage average]] damage at the end of each of the [[lookup @name lowercase]]{monster}'s turns.</p><p>If the [[lookup @name"
  + " lowercase]]{monster} dies, a swallowed creature is no longer Restrained and can escape from the corpse.</p>";

test("R6: a swallow's Restrained ends with its swallower, and its damage each turn is a swallowed Trigger whatever its activation", () => {
  const result = feat("Swallow", TOAD, {
    s: activity("actswallow000000", "save", {activation: {type: "action", override: false}, save: {ability: ["dex"], dc: {calculation: "", formula: "13"}},
      target: {override: false, template: {}, affects: {type: "creature", count: "1"}}, effects: [{_id: "effswallowed0000"}]}),
    d: activity("actswallowed0000", "damage", {name: "Damage: Swallowed", activation: {type: "action", override: false},
      target: {override: false, template: {}, affects: {type: "creature"}}, damage: d6(["acid"], 3)})},
  [effect("effswallowed0000", "Blinded and Restrained", ["blinded", "restrained"])]);
  const actions = result.items.filter(item => item.type === "action");
  assert.deepEqual(actions.length, 1, "its swallowed damage is no Action");
  const {definition, ruleElements} = actions[0].system;
  assert.deepEqual(definition.effects.map(entry => [entry.conditionId, entry.metadata?.endsWhen ?? null]),
    [["blinded", null], ["restrained", "sourceDies"]]);
  const swallowed = ruleElements.find(rule => rule.data?.around?.swallowed);
  assert.deepEqual([swallowed.data.event, swallowed.data.action.damage[0].damageType], ["turn.ended", "acid"]);
  valid(definition);
  // Without the death sentence nothing ends it.
  const lasting = feat("Swallow", TOAD.replace(/<p>If the .*<\/p>$/u, ""), {
    s: activity("actswallow000000", "save", {activation: {type: "action", override: false}, save: {ability: ["dex"], dc: {calculation: "", formula: "13"}},
      effects: [{_id: "effswallowed0000"}]})}, [effect("effswallowed0000", "Restrained", ["restrained"])]);
  assert.equal(lasting.items[0].system.definition.effects[0].metadata, undefined);
});

test("escape-move: a dead swallower's corpse is left by Slip (escapeMove), Prone on the way out; its exit activity is no Action", () => {
  assertReads(corpseEscape, {reads: [
    {name: "Giant Toad", text: "If it dies, a swallowed creature is no longer Restrained and can escape from the corpse using 5 feet of movement,"
      + " exiting with the &amp;Reference[Prone apply=false] condition.", expected: {feet: 5, prone: true}},
    {name: "Purple Worm", text: "If the purple worm dies, any swallowed creature no longer has the Restrained and can escape from the corpse by"
      + " using 20 feet of movement, exiting Prone.", expected: {feet: 20, prone: true}},
    {name: "no exit condition", text: "If it dies, a swallowed creature can escape from the corpse using 10 feet of movement.",
      expected: {feet: 10, prone: false}}
  ], misses: [
    {name: "no movement named (R6's toad)", text: "If it dies, a swallowed creature is no longer Restrained and can escape from the corpse."},
    {name: "an escape check", text: "If it dies, a swallowed creature can escape from the corpse with a DC 15 Strength (Athletics) check."},
    {name: "not a death", text: "A swallowed creature can escape from the corpse using 5 feet of movement."}
  ]});
  const text = TOAD.replace("can escape from the corpse.", "can escape from the corpse using 5 feet of movement, exiting with the"
    + " &amp;Reference[Prone apply=false] condition.");
  const exit = type => activity("actexitcorpse000", "utility", {name: "Escape Corpse", activation: {type, override: false},
    effects: [{_id: "effexitprone0000"}]});
  const swallow = (activities, words=text) => feat("Swallow", words, {
    s: activity("actswallow000000", "save", {activation: {type: "action", override: false}, save: {ability: ["dex"], dc: {calculation: "", formula: "13"}},
      target: {override: false, template: {}, affects: {type: "creature", count: "1"}}, effects: [{_id: "effswallowed0000"}]}), ...activities},
  [effect("effswallowed0000", "Blinded, Restrained, and Total Cover", ["coverTotal", "blinded", "restrained"]),
    effect("effexitprone0000", "Prone", ["prone"])]);
  for ( const type of ["special", "action"] ) {
    const result = swallow({e: exit(type)});
    const actions = result.items.filter(item => item.type === "action");
    assert.deepEqual(actions.map(item => item.name), ["Swallow"], `${type}: the corpse's exit is not the swallower's Action`);
    assert.deepEqual(result.notes, [], type);
    const {definition} = actions[0].system;
    valid(definition);
    assert.deepEqual(definition.effects.map(entry => [entry.conditionId, entry.metadata ?? null]), [
      ["coverTotal", {escapeMove: {feet: 5, sourceDead: true}, escapeEndsAll: true,
        escapeAdds: {slip: {effects: [{id: "exit-prone", type: "condition", conditionId: "prone"}]}}}],
      ["blinded", null], ["restrained", {endsWhen: "sourceDies"}]]);
  }
  // The Purple Worm's and Kraken's wording ("any swallowed creature no longer has the Restrained condition") ends its
  // Restrained with its swallower too.
  const worm = swallow({}, "<p>If the purple worm dies, any swallowed creature no longer has the Restrained condition and can"
    + " escape from the corpse by using 20 feet of movement, exiting Prone.</p>");
  assert.deepEqual(worm.items[0].system.definition.effects.map(entry => [entry.conditionId, entry.metadata?.endsWhen ?? null,
    entry.metadata?.escapeMove ?? null]), [["coverTotal", null, {feet: 20, sourceDead: true}], ["blinded", null, null],
    ["restrained", "sourceDies", null]]);
  // Without the movement sentence: no Slip, and the exit stays the passive note it was.
  const unread = swallow({e: exit("special")}, TOAD);
  assert.equal(unread.items[0].system.definition.effects[0].metadata, undefined);
  assert.ok(unread.notes.some(note => note.includes("\"Escape Corpse\" is passive or triggered")));
});

test("R7: a passive status another Item of its creature applies (Ooze Cube's Total Cover, Engulf's) is a restatement, not a gap", () => {
  const cube = applied => feat("Ooze Cube", "<p>Creatures inside the cube have &amp;Reference[Total Cover].</p>", {
    u: activity("actcover00000000", "utility", {name: "Total Cover", effects: [{_id: "effcover00000000"}]})},
  [effect("effcover00000000", "Total Cover", ["coverTotal"])], {creature: {...CREATURE, appliedStatuses: applied}});
  assert.deepEqual(cube({testEngulf000000: ["coverTotal", "restrained"]}).notes, []);
  assert.ok(cube({}).notes[0].startsWith("\"Total Cover\" is passive or triggered"), "a lone passive status keeps its note");
  assert.deepEqual(cube({[id("Ooze Cube")]: ["coverTotal"]}).notes.length, 1, "its own Item is not another's");
});

const PHANTASMAL = "<p>You attempt to craft an illusion in the mind of a creature you can see within range. The target makes an Intelligence"
  + " saving throw.</p><p>An affected target can even take damage from the illusion. On each of your turns, such a phantasm can deal 2d8"
  + " Psychic damage to the target if it is in the phantasm's area or within 5 feet of the phantasm.</p>";

test("R8a: Phantasmal Force's cast is one creature, its marker a status, and its Phantasm Damage a once-a-turn follow-up at that creature", () => {
  const result = spell("Phantasmal Force", PHANTASMAL, {
    c: activity("actcast000000000", "save", {name: "Cast", activation: {type: "action", override: false}, save: {ability: ["int"],
      dc: {calculation: "spellcasting", formula: ""}}, range: {override: false},
    target: {override: true, prompt: false, template: {type: "cube", size: "10", units: "ft"}, affects: {type: "creature", count: "1"}},
    effects: [{_id: "effseeing0000000", onSave: false}]}),
    d: activity("actphantasm00000", "damage", {name: "Phantasm Damage", activation: {type: "", override: true}, range: {override: true, units: "ft",
      value: "5"}, damage: {parts: [{number: 2, denomination: 8, bonus: "", types: ["psychic"]}]}})},
  [effect("effseeing0000000", "Seeing Illusions", [], {value: 60, units: "seconds", expiry: "turnStart"})],
  {level: 2, school: "ill", activation: {type: "action", condition: ""}, range: {units: "ft", value: 60}, properties: ["vocal", "concentration"]});
  const [cast, phantasm] = result.items;
  assert.deepEqual([cast.system.definition.targeting, cast.system.definition.area], [{type: "single", required: true, count: 1,
    eligible: {equals: {path: "seenBySource", value: true}}}, undefined],
    "the 10-foot Cube is the phantasm's size, not an area");
  assert.equal(cast.system.definition.effects[0].slug, "seeing-illusions");
  const {definition} = phantasm.system;
  assert.deepEqual([definition.costs, definition.targeting, definition.requires, definition.metadata.followUp],
    [{allOf: [{capability: "phantasmal-force-follow-up", amount: 1}]}, {type: "single", required: true, count: 1, sourceCondition: "seeing-illusions"},
      {equals: {path: "ownTurn", value: true}}, true]);
  assert.deepEqual(phantasm.system.ruleElements.map(rule => [rule.type, rule.data.resourceId, rule.data.maximum, rule.data.recovery]),
    [["GrantResource", "phantasmal-force-follow-up", 1, "turn"]], "its pool is its document's, not its activity name's");
  assert.ok(result.notes.some(note => note.startsWith("follow-up: where its target must be (\"if it is in the phantasm's area")));
  assert.ok(!result.notes.some(note => note.includes("is passive or triggered")));
  for ( const item of result.items ) valid(item.system.definition);
});

test("R8a: a never-placed square on a space (Oil's Douse Space) stays an area; one that burns only once lit is noted", () => {
  const douse = text => convertItem({_id: id("Oil"), name: "Oil", type: "consumable", img: "icons/svg/item-bag.svg", effects: [], system: {source: SRD,
    identifier: "oil", description: {value: text}, activities: {
      d: activity("actdouse00000000", "damage", {name: "Douse Space", activation: {type: "action", override: false}, range: {units: "ft", value: "5"},
        target: {override: false, prompt: false, template: {type: "square", size: "5", units: "ft"}, affects: {type: "space", count: "1"}},
        damage: d6(["fire"])})}}});
  const oil = douse("<p>You can douse a 5-foot-square area.</p>");
  assert.deepEqual(oil.items.find(item => item.type === "action").system.definition.area, {shape: "cube", size: {value: 5, unit: "ft"}});
  const lit = note => note.includes("burns only once lit");
  assert.ok(!oil.notes.some(lit), "no lighting in its text: no note");
  // Our own wording: a puddle that burns for a while once set alight.
  const puddle = douse("<p>Spill the flask over a 5-foot square. If lit, the puddle flares for a round and deals 4 Fire damage to any"
    + " creature that enters the square or ends its turn in it.</p>");
  assert.ok(puddle.notes.some(lit), "its lit burning is by hand, its damage rolled as poured");
});

// Our own wording, in Oil's shape: a failure coats its creature, and the first hit of one damage type burns once more.
const TAR = "<p>Hurl the flask at a creature within 20 feet. It makes a Dexterity saving throw or is coated in tar. If the target"
  + " takes Fire damage before the tar sets (after 2 minutes), the target takes an extra 3 Fire damage from the blazing tar.</p>";
const burning = (amount, extra, type="fire") => ({schemaVersion: 1, id: "tar-flask-burning", type: "Trigger", data: {kind: "automation",
  event: "damage.taken", endsEffect: true, predicate: {equals: {path: `event.data.damageTaken.${type}`, value: true}},
  action: {schemaVersion: 1, id: "action:tar-flask-burning", label: "Tar Flask", costs: {allOf: []}, range: {type: "self"},
    targeting: {type: "self"}, damage: [{id: "extra", expression: {type: "constant", value: amount}, damageType: extra, provenance: "additional"}]}}});

test("a failed save's mark that burns once on a damage type (Oil): an effect whose damage.taken Trigger ends it and deals the extra", () => {
  const read = text => damageTakenRider({name: "Tar Flask"}, {system: {description: {value: text}}});
  assertReads(read, {reads: [
    {name: "Oil's shape", text: TAR, expected: {duration: {value: 2, units: "minutes"}, rule: burning(3, "fire")}},
    {name: "its own damage of another type, in rounds", text: "<p>If the target takes Cold damage before the frost melts (after 3 rounds), it"
      + " takes an extra 4 Thunder damage.</p>", expected: {duration: {value: 3, units: "rounds"}, rule: burning(4, "thunder", "cold")}},
    {name: "dnd5e's inline damage", text: "<p>If the target takes Fire damage before the tar sets (after 2 minutes), the target takes an extra"
      + " [[/damage 3 type=fire]] damage.</p>", expected: {duration: {value: 2, units: "minutes"}, rule: burning(3, "fire")}}],
  misses: [
    {name: "no trigger, only extra damage", text: "<p>The target takes an extra 5 Fire damage from burning oil.</p>"},
    {name: "a type that is none", text: "<p>If the target takes Shadow damage before the gloom lifts (after 1 minute), it takes an extra 2"
      + " Shadow damage.</p>"},
    {name: "no time it lasts", text: "<p>If the target takes Fire damage before it washes off, it takes an extra 5 Fire damage.</p>"}]});

  const flask = text => convertItem({_id: id("Tar Flask"), name: "Tar Flask", type: "consumable", img: "icons/svg/item-bag.svg", effects: [],
    system: {source: SRD, identifier: "tar-flask", description: {value: text}, activities: {
      t: activity("actthrow00000000", "save", {name: "Throw", activation: {type: "action", override: false}, range: {units: "ft", value: "20"},
        target: {override: false, template: {}, affects: {type: "creature", count: "1"}},
        save: {ability: ["dex"], dc: {calculation: "", formula: "13"}}})}}});
  const converted = flask(TAR);
  const action = converted.items.find(item => item.type === "action");
  valid(action.system.definition);
  assert.deepEqual(action.system.definition.effects, [{id: "effect-1", type: "effect", name: "Tar Flask", img: "icons/svg/item-bag.svg",
    ruleElements: [burning(3, "fire")], duration: {value: 2, units: "minutes"}, saveOutcomePolicy: "failure"}]);
  assert.deepEqual(action.flags.wildpath.conversion.notes, []);
  // Without the burning sentence the failure still only rolls, by hand.
  const plain = flask("<p>Hurl the flask at a creature within 20 feet. It makes a Dexterity saving throw or is coated in tar.</p>")
    .items.find(item => item.type === "action");
  assert.equal(plain.system.definition.effects, undefined);
  assert.deepEqual(plain.flags.wildpath.conversion.notes, ["rolled (save); what it does is by hand"]);
});

const QUIVERING = "<p>When you hit a creature with an Unarmed Strike, you can expend 4 Focus Points to start these imperceptible vibrations,"
  + " which last for a number of days equal to your Monk level. The vibrations are harmless unless you take an action to end them.</p><p>You"
  + " can have only one creature under the effect of this feature at a time.</p>";

test("R8b: a passive utility's mark on the creature hit (Quivering Palm), and its End Action only at that creature, ending it", () => {
  const palm = (text, duration=null) => convertItem({_id: id("Quivering Palm"), name: "Quivering Palm", type: "feat", img: "icons/svg/item-bag.svg",
    effects: [effect("effvibrations000", "Lethal Vibrations")], system: {source: SRD, identifier: "quivering-palm", type: {value: "class"},
      description: {value: text}, activities: {
        e: activity("actend0000000000", "save", {name: "End Vibrations", activation: {type: "action", override: false}, save: {ability: ["con"],
          dc: {calculation: "wis", formula: ""}}, target: {override: false, template: {}, affects: {type: "creature", count: "1"}},
          damage: {parts: [{number: 10, denomination: 12, bonus: "", types: ["force"]}], onSave: "half"}}),
        i: activity("actinstill000000", "utility", {name: "Instill Vibrations", activation: {type: "", override: false,
          condition: "When you hit a creature with an Unarmed Strike"}, target: {override: false, template: {}, affects: {type: "creature", count: "1"}},
          effects: [{_id: "effvibrations000"}], consumption: {targets: [{type: "itemUses", value: "4", target: "Compendium.dnd5e.classes24.Item.phbmnkMonksFocus"}]},
          ...(duration ? {duration} : {})})}}},
  {names: {phbmnkMonksFocus: "Monk's Focus"}});
  const result = palm(QUIVERING);
  const instill = result.items.find(item => item.name.includes("Instill"));
  const end = result.items.find(item => item.name.includes("End"));
  assert.deepEqual(instill.system.definition.effects.map(entry => [entry.slug, entry.replacesEarlier]), [["lethal-vibrations", true]]);
  assert.deepEqual(instill.system.definition.costs, {allOf: [{capability: "monk-s-focus", amount: 4}]});
  const [offer] = instill.system.ruleElements;
  assert.deepEqual([offer.data.kind, offer.data.event, offer.data.match.tagsAll], ["reaction", "attack.hit", ["unarmed"]]);
  assert.deepEqual([end.system.definition.targeting.sourceCondition, end.system.definition.ends],
    ["lethal-vibrations", {statuses: ["lethal-vibrations"], fromSource: true}]);
  assert.ok(!result.notes.some(note => note.includes("is passive or triggered")));
  for ( const item of result.items ) valid(item.system.definition);
  // Without "only one creature ... at a time" a new mark does not replace the last.
  assert.equal(palm(QUIVERING.replace(/<p>You can have only one.*<\/p>/u, "")).items.find(item => item.name.includes("Instill"))
    .system.definition.effects[0].replacesEarlier, undefined);
  // Without a duration its mark lasts until ended; with its activity's "@classes.monk.levels" days, that many as it lands.
  assert.equal(instill.system.definition.effects[0].duration, undefined);
  assert.deepEqual(instill.flags.wildpath.conversion.notes, ["mark: how long it lasts and other ways its text ends it are by hand"]);
  const timed = palm(QUIVERING, {units: "day", value: "@classes.monk.levels"}).items.find(item => item.name.includes("Instill"));
  assert.deepEqual(timed.system.definition.effects[0].duration, {value: {type: "class-level", class: "monk"}, units: "days"});
  assert.deepEqual(timed.flags.wildpath.conversion.notes, ["mark: other ways its text ends it are by hand"]);
  valid(timed.system.definition);
});

const BERSERK = "<p>Whenever the [[lookup @name lowercase]]{monster} starts its turn &amp;Reference[Bloodied], roll [[/r 1d6]]. On a 6, the"
  + " [[lookup @name lowercase]]{monster} goes berserk. On each of its turns while berserk, the golem attacks the nearest creature it can see."
  + " Once the golem goes berserk, it remains so until it is destroyed or it is no longer Bloodied.</p>";
const berserk = text => feat("Berserk", text, {u: activity("actberserk000000", "utility", {name: "Berserk Check", activation: {type: "special",
  override: false, condition: "starts its turn &Reference[Bloodied]"}, effects: [{_id: "effberserk000000"}], roll: {formula: "1d6"}})},
[effect("effberserk000000", "Berserk", [], {value: 99, units: "rounds"})]);

test("R9: a state rolled for as a Bloodied turn starts (a golem's Berserk) is a draw keeping its marker on a 6, ended once not Bloodied", () => {
  const result = berserk(BERSERK);
  const [rule] = result.items[0].system.ruleElements;
  assert.deepEqual([rule.data.event, rule.data.predicate], ["turn.started", {all: [{bloodied: true}, {not: {hasCondition: "berserk"}}]}]);
  const {action} = rule.data;
  assert.deepEqual(action.draw, {choiceId: "roll", formula: "1d6"});
  const [keep] = action.configuration[0].effects;
  assert.deepEqual([keep.keep["roll-6"], keep.keep["roll-3"]], [["berserk"], []]);
  const [marker] = action.effects;
  assert.deepEqual([marker.slug, marker.ruleElements[0].data.predicate, marker.ruleElements[0].data.action.ends],
    ["berserk", {not: {bloodied: true}}, {statuses: ["berserk"]}]);
  // "attacks the nearest creature it can see": its marker's Compel; without that sentence, nothing more is read.
  assert.deepEqual(marker.ruleElements.slice(1), [{schemaVersion: 1, id: "compel-nearest", type: "Compel", data: {attack: "nearest", forced: true, multiattack: true}}]);
  assert.deepEqual(result.notes, ["draw: its result attacks only the nearest creature it can see; what else its text says is by hand"]);
  const plain = berserk(BERSERK.replace(" On each of its turns while berserk, the golem attacks the nearest creature it can see.", ""));
  assert.deepEqual([plain.items[0].system.ruleElements[0].data.action.effects[0].ruleElements.length, plain.notes],
    [1, ["draw: what else its result's text says is by hand"]]);
  valid(action);
  // Without its ending ("no longer Bloodied") nothing is read.
  assert.ok(berserk(BERSERK.replace(" or it is no longer Bloodied", "")).notes[0].includes("is passive or triggered"));
});

// Synthetic wording in our own words, in the shape of a book trait (a Flumph's Prone Deficiency, closed on the book reconvert).
const TOPPLE = "<p>If the [[lookup @name lowercase]] receives the Prone condition, roll a die. On an odd number, it has the"
  + " &amp;Reference[Incapacitated apply=false] condition. At the end of each of its turns, the [[lookup @name lowercase]] makes a DC"
  + " [[lookup @save.dc.value activity=acttopplesave000]] Dexterity saving throw, ending the Incapacitated condition on a success.</p>";
// What readConditionGainedRoll reads is the document's plain text (its tags gone).
const untagged = html => html.replace(/<[^>]+>/g, " ");
const topple = (text, saveDC="10") => feat("Topple Weakness", text, {
  r: activity("acttoppleroll000", "utility", {name: "Roll a Die", sort: 1, roll: {formula: "1d6"}}),
  s: activity("acttopplesave000", "save", {sort: 2, save: {ability: ["dex"], dc: {calculation: "", formula: saveDC}}})});

test("B21: a die rolled as its creature gains a condition is an effect.applied Trigger drawing its parity's condition, saved out of each turn", () => {
  assertReads(readConditionGainedRoll, {reads: [
    {name: "2024 wording, DC from its save activity", text: untagged(TOPPLE),
      expected: {gained: "prone", faces: 6, parity: "odd", given: "incapacitated", timing: "turnEnd", ability: "agility"}},
    {name: "2014 wording, a reference with its label", text: "If the bogwing is knocked prone, roll a die. On an even result, the bogwing"
      + " flails and is &amp;Reference[stunned]{stunned}. At the start of each of its turns, the bogwing can make a DC 12 Constitution saving"
      + " throw, ending the stunned condition if it succeeds.",
      expected: {gained: "prone", faces: 6, parity: "even", given: "stunned", timing: "turnStart", ability: "fortitude", dc: 12}},
    {name: "a named die", text: "If it gains the Grappled condition, roll a d4. On an odd roll, it has the Frightened condition. At the end"
      + " of each of its turns, it makes a DC 11 Wisdom saving throw, ending it on a success.",
      expected: {gained: "grappled", faces: 4, parity: "odd", given: "frightened", timing: "turnEnd", ability: "wits", dc: 11}}
  ], misses: [
    {name: "no repeated save", text: "If it receives the Prone condition, roll a die. On an odd number, it has the Incapacitated condition."},
    {name: "not a condition", text: "If it receives the Prone condition, roll a die. On an odd number, it is upset. At the end of each of its"
      + " turns, it makes a DC 10 Dexterity saving throw, ending it on a success."},
    {name: "a number, not a parity", text: "If it receives the Prone condition, roll a d6. On a 6, it has the Stunned condition. At the end"
      + " of each of its turns, it makes a DC 10 Dexterity saving throw, ending it on a success."}
  ]});

  const result = topple(TOPPLE);
  assert.deepEqual(result.notes, [], "both passive activities fold into the Trigger");
  assert.equal(result.items.length, 1);
  const [rule] = result.items[0].system.ruleElements;
  assert.deepEqual([rule.type, rule.data.event, rule.data.match], ["Trigger", "effect.applied", {tagsAny: ["status:prone"]}]);
  const {action} = rule.data;
  assert.deepEqual(action.draw, {choiceId: "roll", formula: "1d6"});
  assert.deepEqual(action.effects, [{id: "incapacitated", type: "condition", conditionId: "incapacitated",
    metadata: {repeatSave: {timing: "turnEnd", ability: "agility", dc: 10}}}]);
  const [keep] = action.configuration[0].effects;
  assert.deepEqual([1, 2, 3, 4, 5, 6].map(roll => keep.keep[`roll-${roll}`].length), [1, 0, 1, 0, 1, 0], "odd numbers keep it");
  valid(action);
  // Without a DC in its text or its save activity nothing is read.
  assert.ok(topple(TOPPLE, "").notes.some(note => note.includes("is passive or triggered")));
});

// Framework 8 (compulsions): a leash, a keep-out and an attack on the nearest creature, "you" being the effect's giver.
// The leash and keep-out wordings are synthetic, in the shape of the book spells that use them.
test("compelRules reads a leash, a keep-out and a nearest-creature attack, and nothing anchored elsewhere", () => {
  const compel = (id, data) => [{schemaVersion: 1, id, type: "Compel", data}];
  assertReads(compelRules, {none: [], reads: [
    {name: "leash", text: "It can't willingly move to a space that is more than 20 feet away from you.", expected: compel("compel-within", {move: "within", feet: 20})},
    {name: "leash, curly", text: "the target can’t willingly move to a space more than 15 feet from you", expected: compel("compel-within", {move: "within", feet: 15})},
    {name: "keep-out", text: "The creature can't willingly end its move in a space within 10 feet of you.", expected: compel("compel-outside", {move: "outside", feet: 10})},
    {name: "berserk", text: "While raging, the beast attacks the nearest creature it can see.", expected: compel("compel-nearest", {attack: "nearest"})}],
  misses: [
    {name: "anchored on another creature", text: "If the creature is within 5 feet of the target, the creature can't willingly move away."},
    {name: "fleeing, no distance", text: "It must spend its turns trying to move as far away from you as it can."},
    {name: "nearest, not an attack", text: "It moves toward the nearest creature it can see."}]});
});

test("an effect whose failed save leashes its creature to the caster takes that Compel", () => {
  const leash = text => spell("Tether Hex", text, {s: activity("actsave000000000", "save", {save: {...SPELL_SAVE, ability: ["wis"]},
    effects: [{_id: "efftether0000000"}], consumption: {targets: [], spellSlot: true}})}, [effect("efftether0000000", "Tethered")]);
  const result = leash("<p>The target makes a Wisdom saving throw. On a failed save, it can't willingly move to a space that is more than"
    + " 30 feet away from you for the duration.</p>");
  const tethered = result.items[0].system.definition.effects[0];
  assert.deepEqual(tethered.ruleElements, [{schemaVersion: 1, id: "compel-within", type: "Compel", data: {move: "within", feet: 30}}]);
  valid(result.items[0].system.definition);
  const loose = leash("<p>The target makes a Wisdom saving throw. On a failed save, it feels the pull of your voice.</p>");
  assert.deepEqual(loose.items[0].system.definition.effects[0].ruleElements ?? [], []);
});

// Synthetic wording in this project's own words, shaped as the PHB's Bestial Fury and Create Thrall rows (gap cluster summon-mod).
const MARK_TEXT = "<p>When you cast Summon Hound, the hound is yours to command.</p><p>The first time each turn the hound hits a creature under"
  + " the effect of your Witch Mark spell, it deals extra Necrotic damage to the target equal to the bonus damage of that spell.</p>";
const markActivity = (part=d6(["necrotic"]).parts[0]) => activity("actmarkdamage000", "damage", {damage: {parts: [part]}});
const markFeat = (text, part, options={}) => feat("Hound Fury", text, {d: markActivity(part)}, [], options);

test("summonMarkDamage: its summons' extra damage against its own mark is a SummonRules rule naming the Action that summons them", () => {
  const read = text => summonMarkDamage({name: "Hound Fury", system: {description: {value: text}}}, markActivity());
  const rules = (summons, mark="witch-mark", damageType="necrotic") => ({schemaVersion: 1, id: "hound-fury-summon-damage", type: "SummonRules",
    predicate: {tagsAll: [summons]}, data: {rules: [{schemaVersion: 1, id: "hound-fury-summon-damage", type: "ExtraDamage",
      predicate: {all: [{tagsAny: ["melee", "ranged"]}, {equals: {path: `attack.fromSummoner.${mark}`, value: true}}]},
      data: {domains: ["damage"], expression: {type: "dice", number: 1, faces: 6}, damageType, once: "turn"}}]}});
  assertReads(read, {reads: [
    {name: "a spell it casts", text: MARK_TEXT, expected: rules("spell:summon-hound")},
    {name: "a linked spell, \"it\" hitting, a mark with an apostrophe", text: "<p>You can cast @UUID[Compendium.x.spells.Item.abc]{Summon Hound}.</p>"
      + "<p>The first time each turn it hits a creature under the effect of your Hunter’s Mark spell, the hound deals extra Force damage"
      + " equal to the bonus damage of that spell.</p>", expected: rules("spell:summon-hound", "hunters-mark", "force")},
    {name: "a feature's creature", text: "<p>Order your Primal Companion beast to strike.</p><p>The first time each turn it hits a creature"
      + " under the effect of your Hex, it deals extra Psychic damage equal to the bonus damage of that spell.</p>",
    expected: rules("id:action:srd-primal-companion-summon-companion", "hex", "psychic")}
  ], misses: [
    {name: "no summoning Action named", text: MARK_TEXT.replace("When you cast Summon Hound, the", "The")},
    {name: "a feature no table knows", text: MARK_TEXT.replace("When you cast Summon Hound, the hound", "Your Shadow Hound creature")},
    {name: "its own hits", text: "<p>When you cast Summon Hound, it comes.</p><p>The first time each turn you hit a creature under the effect"
      + " of your Witch Mark spell, you deal extra Necrotic damage equal to the bonus damage of that spell.</p>"},
    {name: "not a damage type", text: MARK_TEXT.replace("Necrotic", "Shadow")}
  ]});
  assert.equal(summonMarkDamage({name: "Hound Fury", system: {description: {value: MARK_TEXT}}},
    {...markActivity(), activation: {type: "bonus"}}), null, "an activity used on its own is no passive rider");
  // Converted: the feature carries the rule and no Action; its dice by the summoner's class scale are kept as a table.
  const scaled = markFeat(MARK_TEXT, {custom: {enabled: true, formula: "@scale.ranger.mark"}, number: null, denomination: 0, bonus: "",
    types: ["necrotic"]}, {scales: {"ranger.mark": {1: {number: 1, faces: 6}, 20: {number: 1, faces: 10}}}});
  assert.deepEqual(scaled.items.map(item => item.type), ["feature"]);
  const [rule] = scaled.items[0].system.ruleElements.filter(entry => entry?.type === "SummonRules");
  assert.deepEqual(rule.data.rules[0].data.expression, {type: "table", key: {type: "class-level", class: "ranger"},
    rows: {1: {type: "dice", number: 1, faces: 6}, 20: {type: "dice", number: 1, faces: 10}}});
  assert.deepEqual(scaled.notes, []);
  // "can use it twice" (its command economy) stays by hand; an unread text keeps its passive note.
  assert.deepEqual(markFeat(`<p>The hound can use it twice.</p>${MARK_TEXT}`).notes, ["summon: its creature using that Action twice when commanded is by hand"]);
  assert.ok(markFeat(MARK_TEXT.replace("Necrotic", "Shadow")).notes.some(note => note.includes("is passive or triggered")));
});

// Synthetic wording in this project's own words, shaped as the PHB's Exceptional Training row (gap cluster fw-companion).
const TRAINED_TEXT = "<p>When you take a Bonus Action to command your Primal Companion beast to take an action, you can also command it to"
  + " take another action using its own Bonus Action.</p><p>Also, whenever it hits with an attack roll and deals damage, it can deal your"
  + " choice of Force damage or its normal damage type.</p>";

test("summonDamageTypes: a feature's creature dealing another damage type on its hits is a SummonRules damage-types RollOutcome", () => {
  const read = text => summonDamageTypes({name: "Wild Training", system: {description: {value: text}}});
  const rules = damageType => ({schemaVersion: 1, id: "wild-training-summon-damage-type", type: "SummonRules",
    predicate: {tagsAll: ["id:action:srd-primal-companion-summon-companion"]}, data: {rules: [{schemaVersion: 1,
      id: "wild-training-summon-damage-type", type: "RollOutcome", data: {outcome: "damage-types", domains: ["damage.melee", "damage.ranged"],
        damageTypes: [damageType]}}]}});
  assertReads(read, {reads: [
    {name: "Force on its hits", text: TRAINED_TEXT, expected: rules("force")},
    {name: "the beast hitting, an attack, Radiant", text: "<p>You train your Primal Companion beast.</p><p>Whenever the beast hits with an"
      + " attack and deals damage, the beast can deal your choice of Radiant damage or its normal damage type.</p>", expected: rules("radiant")}
  ], misses: [
    {name: "its summoner's own hits", text: "<p>You train your Primal Companion beast.</p><p>Whenever you hit with an attack roll and deal"
      + " damage, you can deal your choice of Force damage or its normal damage type.</p>"},
    {name: "a creature no table knows", text: TRAINED_TEXT.replace("your Primal Companion beast", "your Shadow Hound creature")},
    {name: "not a damage type", text: TRAINED_TEXT.replace("Force", "Shadow")}
  ]});
  // Converted: the feature carries the rule; dnd5e's enchantment for it and the further command's Bonus Action use are no Actions.
  const trained = feat("Wild Training", TRAINED_TEXT, {c: activity("actcommand000000", "utility", {name: "Command", activation: {type: "bonus",
    override: false, condition: ""}}), e: activity("actenchant000000", "enchant", {name: "Train", activation: {type: "special", override: false,
    condition: ""}})});
  assert.deepEqual(trained.items.map(item => item.type), ["feature"]);
  assert.deepEqual(trained.items[0].system.ruleElements.filter(rule => rule.type === "SummonRules"), [rules("force")]);
  assert.deepEqual(trained.notes, ["summon: the further action its creature takes with its own Bonus Action when commanded is by hand"]);
});

test("a self-range utility affecting only its user puts its effect on that user, its template only the sense's reach (Detect Magic)", () => {
  const radius = {template: {type: "radius", size: "30", units: "ft"}, affects: {type: "self"}};
  const sense = (name, act, effects, data={}) => spell(name, "<p>For the duration, you sense nearby things within 30 feet of yourself.</p>",
    {u: activity("actsense00000000", act, {activation: {type: "action", override: false}, effects: [{_id: "effsense00000000"}], ...data})},
    effects, {activation: {type: "action", condition: ""}, target: radius});
  const [detect] = sense("Detect Sense", "utility", [effect("effsense00000000", "Detect Sense", [], {value: 600, units: "seconds"})]).items;
  const {definition} = detect.system;
  assert.deepEqual(definition.targeting, {type: "self"}, "the caster alone, not each creature within 30 feet");
  assert.equal(definition.area, undefined);
  assert.deepEqual(definition.effects.map(e => e.name), ["Detect Sense"]);
  valid(definition);
  // A save its creatures around make keeps its Emanation.
  const [burst] = sense("Burst Sense", "save", [effect("effsense00000000", "Burst Sense")], {save: SPELL_SAVE}).items;
  assert.deepEqual([burst.system.definition.targeting.type, burst.system.definition.area?.shape], ["area", "emanation"]);
});

test("withLongUses: a module's Action activated in minutes takes them (longUse) in place of its note; convertItem alone keeps the note", () => {
  const converted = () => feat("Slow Bell", "<p>The bell hums.</p>", {a: activity("actbell000000000", "heal", {activation: {type: "minute", value: 10, override: true},
    range: {units: "self", override: true}, target: {override: true, prompt: false, template: {}, affects: {type: "self"}},
    healing: {number: 1, denomination: 4, bonus: "", types: ["healing"], custom: {enabled: false, formula: ""}, scaling: {}}})});
  const note = /not an action-economy cost/;
  const plain = converted();
  assert.equal(plain.items.some(item => item.system.definition?.longUse), false);
  assert.ok(plain.notes.some(entry => note.test(entry)));
  const read = withLongUses(converted());
  const action = read.items.find(item => item.type === "action");
  assert.deepEqual(action.system.definition.longUse, {value: 10, units: "minutes"});
  valid(action.system.definition);
  assert.equal([...read.notes, ...read.items.flatMap(item => item.flags.wildpath.conversion.notes)].some(entry => note.test(entry)), false);
});

test("withLongUses: a spell whose cast is an Action of its own keeps its later damage usable in combat; one that is all damage takes its time", () => {
  const hour = {activation: {type: "hour", value: 1}, range: {units: "touch"}, target: {affects: {type: "creature", count: "1"}, template: {}}};
  const blast = activity("actblast00000000", "save", {name: "Burst", save: {...SPELL_SAVE, ability: ["dex"]},
    damage: {parts: [{number: 2, denomination: 6, bonus: "", types: ["fire"], custom: {enabled: false, formula: ""}, scaling: {}}], onSave: "half"}});
  const times = activities => withLongUses(spell("Ember Seal", "<p>A seal glows.</p>", activities, [], hour)).items
    .filter(item => item.type === "action").map(item => [Boolean(item.system.definition.damage?.length), item.system.definition.longUse ?? null,
      item.flags.wildpath.conversion.notes.some(note => /not an action-economy cost/.test(note))]);
  const time = {value: 1, units: "hours"};
  assert.deepEqual(times({b: blast, c: activity("actcast000000000", "utility", {name: "Draw"})}).sort(), [[false, time, false], [true, null, true]]);
  assert.deepEqual(times({b: blast}), [[true, time, false]]);
});

test("a failed save that sends its creature to a demiplane gives Banished beside its Incapacitated, for as long", () => {
  assertReads(sentToDemiplane, {reads: [
    {name: "Banishment", text: "must succeed on a Charisma saving throw or be transported to a harmless demiplane for the duration.", expected: true},
    {name: "a dragon's Banish", text: "the target has the Incapacitated condition and is transported to a harmless demiplane until the start of", expected: true}
  ], misses: [
    {name: "its later sentence alone", text: "The target is instead transported to a random location on a plane (DM's choice)."},
    {name: "Demiplane's door", text: "You create a shadowy Medium door on a flat solid surface. This door opens to a demiplane that appears to be an empty room."}
  ]});
  const banishment = srdItem("banishment-phbsplBanishment");
  const [incapacitated, banished, ...rest] = banishment.system.definition.effects;
  assert.deepEqual([incapacitated.conditionId, rest], ["incapacitated", []]);
  assert.deepEqual(banished, {...incapacitated, id: "effect-2", conditionId: "banished"}, "the same save, duration and concentration");
  assert.equal(banished.concentration, true);
  assert.deepEqual(banishment.flags.wildpath.conversion.notes, ["banished: a creature its text says doesn't return comes back (by hand)"]);
  valid(banishment.system.definition);
  const banish = packed("srd-creatures", "adult-gold-dragon-mmAdultGoldDrago").items.find(item => item.name === "Banish");
  assert.deepEqual(banish.system.definition.effects.map(row => [row.conditionId, row.duration.expiry]),
    [["incapacitated", "sourceTurnStart"], ["banished", "sourceTurnStart"]]);
});

test("a bonus its caster shares in an Emanation is one Aura for its allies (Pass without Trace)", () => {
  assertReads(sharedBonusAura, {reads: [
    {name: "Pass without Trace", text: "You radiate a concealing aura in a 30-foot Emanation for the duration. While in the aura, you and each creature you choose have a +10 bonus to Dexterity (Stealth) checks and leave no tracks.", expected: 30}
  ], misses: [
    {name: "creatures inside only", text: "in a 30-foot Emanation for the duration. While in the aura, creatures of your choice have Advantage on saving throws."},
    {name: "its caster alone", text: "For the duration, you have a +10 bonus to Dexterity (Stealth) checks."}
  ]});
});

// The reconverted SRD packs (convert-dnd5e-srd.mjs), read from packs/_source.
test("the SRD's own long casts take their time (longUse); an item's cast, a rune's burst and a later use of the spell stay usable in combat", () => {
  const read = prefix => { const {system, flags} = srdItem(prefix); return [system.definition.longUse ?? null,
    flags.wildpath.conversion.notes.some(note => /not an action-economy cost/.test(note))]; };
  assert.deepEqual(read("prayer-of-healing"), [{value: 10, units: "minutes"}, false]);
  assert.deepEqual(read("animate-dead"), [{value: 1, units: "minutes"}, false]);
  assert.deepEqual(read("glyph-of-warding-spell-glyph"), [{value: 1, units: "hours"}, false]);
  assert.deepEqual(read("heroes-feast-consume-feast"), [{value: 1, units: "hours"}, false], "a time of its own");
  assert.deepEqual(read("glyph-of-warding-explosive-rune"), [null, true]);
  assert.deepEqual(read("instant-summons-recall-object"), [null, true], "only its cast's time");
  assert.deepEqual(read("magical-cunning"), [{value: 1, units: "minutes"}, false], "a feature's rite too");
  assert.deepEqual(read("crystal-ball-scrying-11x9")[0], null, "paid with an Action");
});

test("damage a spell deals later is not dealt on its failed save: its wordings", () => {
  assertReads(damageIfItActs, {reads: [
    {name: "Geas", text: "While Charmed, the creature takes 5d10 Psychic damage if it acts in a manner directly counter to your command. It takes this damage no more than once each day.",
      expected: {number: 5, faces: 10, damageType: "psychic", daily: true}},
    {name: "no limit", text: "While Cursed, the target takes 1d6 Fire damage if it speaks.", expected: {number: 1, faces: 6, damageType: "fire", daily: false}}
  ], misses: [
    {name: "each turn", text: "While Restrained, the target takes 1d6 Piercing damage at the start of each of its turns."},
    {name: "at once", text: "On a failed save, the creature takes 5d10 Psychic damage and has the Charmed condition."}
  ]});
  assertReads(text => extraWhenDamaged(text) || null, {reads: [
    {name: "Bestow Curse", text: "If you deal damage to the target with an attack roll or a spell, the target takes an extra 1d8 Necrotic damage.", expected: true}
  ], misses: [{name: "a weapon's hit", text: "When you hit with an attack roll, the target takes an extra 1d6 Fire damage."}]});
});

test("Geas and Curse Resilience deal nothing as they are cast; Geas' damage is a free later use on a creature its caster charmed with it, once a day", async () => {
  const [geas, later, curse] = ["geas-phbspl", "geas-damage", "bestow-curse-curse-resilience"].map(prefix => srdItem(prefix).system.definition);
  assert.deepEqual([geas.damage, curse.damage], [undefined, undefined]);
  assert.equal(curse.effects[0].ruleElements[0].type, "ExtraDamage", "its later damage is its effect's");
  assert.deepEqual([later.costs, later.configuration, later.metadata.followUp, later.targeting.sourceCondition], [{allOf: []}, undefined, true, geas.id]);
  valid(later);

  const actor = id => ({id, uuid: `Actor.${id}`, documentName: "Actor", effects: []});
  const [bard, other, noble, bystander] = ["bard", "other", "noble", "bystander"].map(actor);
  noble.createEmbeddedDocuments = async (_name, documents) => {
    const created = documents.map((data, index) => ({...structuredClone(data), id: `effect-${noble.effects.length + index}`, statuses: new Set(data.statuses ?? [])}));
    noble.effects.push(...created);
    return created;
  };
  const use = definition => planStagedActionResolution({id: `resolution:${definition.id}`, actorSystem: {resources: {}, pools: []},
    action: {id: "used", uuid: "Actor.bard.Item.used", type: "action", name: "Used", system: {definition}}, source: {actorId: "bard", tokenId: "T1"},
    targets: [{id: "noble", actorId: "noble", tokenId: "token-noble", disposition: "enemy"}]}).state;
  const land = async state => {
    for ( const plan of state.mutationPlans.filter(entry => entry.type === "conditionEffect") ) await commitConditionEffectMutationPlan(noble, plan);
  };
  // The slot, its range and sight are the runtime's.
  const {configuration: _slot, range: _range, ...cast} = geas;
  const failed = rollReply(use({...cast, targeting: {type: "single", required: true, count: 1}, save: {ability: "wits", dc: {value: 15}}}), 2).state;
  assert.deepEqual([failed.pendingRequests, failed.mutationPlans.map(plan => plan.type)], [[], ["conditionEffect", "resourcePayment"]], "Charmed, unhurt");
  await land(failed);
  const world = (tokenId, caster) => ({scenes: [{id: "S", tokens: [{id: tokenId, actorLink: true, actorId: caster.id, actor: caster}]}]});
  const reached = game => [[noble, bard], [noble, other], [bystander, bard]].map(([holder, source]) => markedBy(holder, source, later.targeting.sourceCondition, game));
  assert.deepEqual(reached(world("T1", bard)), [true, false, false], "only the creature this caster has under it");
  assert.deepEqual(reached(world("T2", bard)), [true, false, false], "still, once the Token that cast it is gone (the party's new Tokens)");
  assert.equal(reached(world("T1", other))[0], false, "while that Token stands, it is its own creature's");

  const untouched = () => Boolean(unaffectingRule(noble.effects.map(effect => ({ruleElements: effect.system.ruleElements ?? [], source: {type: "effect", id: effect.id}})), later, {actor: noble}));
  assert.equal(untouched(), false);
  const {range: _special, ...used} = later;
  const asked = use(used);
  assert.deepEqual(asked.pendingRequests.map(request => request.payload.rollRequest.type), ["damage"]);
  await land(answerRoll(asked, {total: 30}).state);
  assert.equal(untouched(), true, "not again that day");
});
