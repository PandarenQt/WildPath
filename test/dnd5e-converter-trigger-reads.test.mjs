import {test} from "node:test";
import assert from "node:assert/strict";
import {convertItem, entersReachAnswer, spellInSpaceAnswer} from "../scripts/content/dnd5e-to-wildpath.mjs";
import {validateActionDefinition} from "../module/helpers/action-definitions.mjs";
import {evaluateRuleElement} from "../module/helpers/rule-elements.mjs";
import {assertReads} from "./fixtures/converter-reads.mjs";

// Gap-analysis G2 read-trigger: a spell cast inside a creature's space answered at once (spellInSpaceAnswer), and a
// reaction attack on a creature entering its reach (entersReachAnswer). Synthetic documents in dnd5e's shape; all wording
// is our own.
const SOURCE = {book: "", license: "", rules: "2024"};
const options = {licensed: () => true};
const activity = (type, name, data={}) => ({_id: `act${type}${name}`.replace(/\W/g, "").padEnd(16, "0").slice(0, 16), type, sort: 0, name,
  activation: {type: "action", override: false, condition: ""}, range: {units: "self", override: false},
  target: {override: false, template: {}, affects: {type: "creature", count: "1"}}, effects: [], consumption: {targets: []}, ...data});
const feat = (name, text, activities) => ({_id: `f${name}`.replace(/\W/g, "").padEnd(16, "0").slice(0, 16), name, type: "feat", effects: [],
  system: {identifier: "", source: SOURCE, type: {value: "feat"}, description: {value: text},
    activities: Object.fromEntries(activities.map(entry => [entry._id, entry]))}});

/** A stat block's save on a spell cast in its space, as dnd5e writes it: its affected creature a lookup, an area of its own. */
const zone = (text, affects={type: "creature", special: "that casts a spell"}) => activity("save", "", {
  target: {override: false, template: {type: "square", size: "15", units: "ft"}, affects},
  save: {ability: ["wis"], dc: {calculation: "", formula: "13"}}, damage: {parts: [], onSave: "none"}});
const LOOKUP_ZONE = "<p><em>Wisdom Saving Throw:</em> DC 13, any [[lookup @target.affects.type activity=x]] [[lookup "
  + "@target.affects.special activity=x]] while inside the [[lookup @name lowercase]]’s space.</p><p><em>Failure:</em> The spell "
  + "fails and is wasted.</p>";

test("a save on any creature casting a spell in its space is a counter used at once (spellInSpaceAnswer)", () => {
  const read = ([text, affects]) => spellInSpaceAnswer(feat("Gloom Cloud", text, []), zone(text, affects));
  const answer = wastes => ({event: "action.declared", match: {phase: "interrupt", tagsAll: ["spell"], notSourceTokenId: "{self}"},
    triggerPredicate: {atMost: {path: "toSource.{self}.distance", value: 0}}, counters: true, always: true, ...(wastes ? {wastes} : {})});
  assertReads(read, {
    reads: [
      {name: "lookups", text: [LOOKUP_ZONE], expected: answer(true)},
      {name: "plain words, not wasted", text: ["<p>Any creature that casts a spell while in the murk's space must succeed on a DC 13 "
        + "Wisdom saving throw. Failure: The spell fails.</p>", {type: "creature", special: ""}], expected: answer(false)}],
    misses: [
      {name: "within some distance, not its space", text: ["<p>Any creature that casts a spell while within 10 feet of the murk must make a "
        + "DC 13 Wisdom saving throw. Failure: The spell fails.</p>"]},
      {name: "its failure does something else", text: [LOOKUP_ZONE.replace("The spell fails and is wasted.", "It takes 2d6 Cold damage.")]},
      {name: "the affected creature is another", text: [LOOKUP_ZONE, {type: "creature", special: "that moves"}]}]});
  assert.equal(spellInSpaceAnswer(feat("Gloom Cloud", LOOKUP_ZONE, []), {...zone(LOOKUP_ZONE), type: "damage"}), null, "a save activity only");
});

test("a spell cast in its space: its own Action, free, at the caster, cancelling a failed save's spell whatever its side", () => {
  const result = convertItem(feat("Gloom Cloud", LOOKUP_ZONE, [zone(LOOKUP_ZONE)]), options);
  const [item] = result.items;
  const {definition} = item.system;
  assert.deepEqual(definition.costs, {allOf: []});
  assert.deepEqual([definition.range, definition.targeting, definition.area], [{type: "special"}, {type: "single", required: true, count: 1},
    undefined], "the caster alone, not dnd5e's area");
  assert.deepEqual([definition.counters, definition.wastes, definition.save.ability], [true, true, "wits"]);
  assert.equal(validateActionDefinition(definition).ok, true, JSON.stringify(validateActionDefinition(definition).errors));
  assert.deepEqual(item.system.ruleElements.find(rule => rule.type === "Trigger").data, {kind: "reaction", event: "action.declared",
    match: {phase: "interrupt", tagsAll: ["spell"], notSourceTokenId: "{self}"},
    triggerPredicate: {atMost: {path: "toSource.{self}.distance", value: 0}}});
  assert.equal(item.flags.wildpath.reactionPolicy, "always", "no choice: it happens on every such spell");
  assert.ok(!result.notes.some(note => note.startsWith("rolled (save)")), "what it does is no longer by hand");

  // Another save keeps dnd5e's Action and area.
  const other = LOOKUP_ZONE.replace("The spell fails and is wasted.", "It takes 2d6 Cold damage.");
  const plain = convertItem(feat("Gloom Cloud", other, [zone(other)]), options).items[0];
  assert.equal(plain.system.definition.counters, undefined);
  assert.ok(plain.system.definition.area, "its area kept");
  assert.equal(plain.flags.wildpath.reactionPolicy, undefined);
});

const STRIKE = "<p><strong>Butt Swing.</strong> After you attack with a Quarterstaff, you can make a Bonus Action attack.</p>"
  + "<p><strong>Reactive Strike.</strong> While you’re holding a Quarterstaff, a Spear, or a weapon that has the Heavy and Reach "
  + "properties, you can take a Reaction to make one melee attack against a creature that enters the reach you have with that weapon.</p>";
const reactive = () => activity("utility", "Reactive Strike", {activation: {type: "reaction", override: false, condition: ""}});

test("a Reaction attack on a creature entering its reach with a named weapon is read (entersReachAnswer)", () => {
  const read = text => entersReachAnswer(feat("Long Haft", text, []), reactive());
  const answer = bases => ({event: "movement.transition-proposed", match: {phase: "interrupt"}, besideOpportunity: true,
    triggerPredicate: {equals: {path: "event.data.relations.{self}.context.hostile", value: true}},
    eachAction: {all: [{tagsAll: ["attack:melee"]}, {oneOf: {path: "action.attack.weapon.base", values: bases}}]},
    replaceCost: {from: "action", to: "reaction"}});
  assertReads(read, {
    reads: [
      {name: "two weapons and the Heavy and Reach phrase", text: STRIKE,
        expected: answer(["quarterstaff", "spear", "glaive", "halberd", "lance", "pike"])},
      {name: "one weapon", text: "<p>While you're holding a Trident, you can take a Reaction to make one melee attack against a creature "
        + "that enters the reach you have with that weapon.</p>", expected: answer(["trident"])},
      {name: "two-word weapons by their WildPath bases", text: "<p>While you're holding a War Pick or a Light Hammer, you can take a "
        + "Reaction to make one melee attack against a creature that enters the reach you have with that weapon.</p>",
        expected: answer(["war-pick", "light-hammer"])}],
    misses: [
      {name: "leaving its reach", text: STRIKE.replace("enters the reach", "leaves the reach")},
      {name: "no weapon held", text: "<p>You can take a Reaction to make one melee attack against a creature that enters the reach you "
        + "have with that weapon.</p>"},
      {name: "a holding clause naming no weapon", text: "<p>While you're holding a weapon, you can take a Reaction to make one melee "
        + "attack against a creature that enters the reach you have with that weapon.</p>"}]});
  assert.equal(entersReachAnswer(feat("Long Haft", STRIKE, []), activity("attack", "Reactive Strike")), null, "a utility activity only");
});

test("Reactive Strike: a Trigger offering its weapon attacks for the Reaction, beside the Opportunity Attack", () => {
  const result = convertItem(feat("Long Haft", STRIKE, [reactive()]), options);
  const item = result.items.find(entry => entry.name === "Long Haft (Reactive Strike)") ?? result.items[0];
  const rule = item.system.ruleElements.find(entry => entry.type === "Trigger");
  assert.equal(rule.data.event, "movement.transition-proposed");
  assert.equal(rule.data.besideOpportunity, true);
  assert.deepEqual(rule.data.replaceCost, {from: "action", to: "reaction"});
  assert.deepEqual(rule.data.eachAction.all[1].oneOf.values, ["quarterstaff", "spear", "glaive", "halberd", "lance", "pike"]);
  assert.equal(evaluateRuleElement(rule, {}).ok, true);
  assert.ok(!result.notes.some(note => note.startsWith("not automated")), "its utility is no longer by hand");
  // Without the reach sentence it stays a utility used by hand.
  const plain = convertItem(feat("Long Haft", STRIKE.replace("enters the reach", "leaves the reach"), [reactive()]), options);
  assert.ok(!plain.items.some(entry => entry.system.ruleElements?.some(element => element.type === "Trigger")));
  assert.ok(plain.notes.some(note => note.startsWith("not automated (utility)")));
});

test("besideOpportunity answers movement only", () => {
  const rule = {schemaVersion: 1, id: "beside", type: "Trigger", data: {kind: "reaction", event: "movement.transition-proposed",
    match: {phase: "interrupt"}, besideOpportunity: true}};
  assert.equal(evaluateRuleElement(rule, {}).ok, true);
  assert.equal(evaluateRuleElement({...rule, data: {...rule.data, event: "attack.hit"}}, {}).ok, false);
});

test("what dnd5e activates as a creature's turn ends is an automatic Trigger, not a free Action (Fire Aura)", () => {
  const aura = (after="", when="At the end of each of the ember's turns", type="turnEnd", whose="of the ember's choice ") => convertItem(feat("Heat", `<p>${when}, each creature ${whose}`
    + `in a 10-foot Emanation originating from the ember takes 5 (1d10) Fire damage.${after}</p>`, [activity("damage", "", {
    activation: {type, override: false, condition: ""}, target: {override: false, template: {type: "radius", size: "10", units: "ft"},
      affects: {type: "creature", choice: true}}, damage: {parts: [{number: 1, denomination: 10, types: ["fire"], bonus: ""}]}})]), options);
  const read = result => result.items.flatMap(item => item.system.ruleElements ?? []).map(({data}) => [data.event, data.around,
    data.action.damage[0].damageType, data.action.effects?.map(effect => effect.conditionId)]);
  const plain = aura();
  assert.deepEqual([plain.items.map(item => item.type), read(plain), plain.notes],
    [["feature"], [["turn.ended", {radius: 10, affects: "enemies"}, "fire", undefined]], []]);
  assert.deepEqual(read(aura(" Creatures and flammable objects in the Emanation start burning.")),
    [["turn.ended", {radius: 10, affects: "enemies"}, "fire", ["burning"]]]);
  // The same under dnd5e's "action" activation, on everyone when it chooses nobody (a Remorhaz's Heat Aura).
  const paid = aura("", undefined, "action", "");
  assert.deepEqual([paid.items.map(item => item.type), read(paid), paid.notes],
    [["feature"], [["turn.ended", {radius: 10, affects: "others"}, "fire", undefined]], []]);
  // An Action whose text says something else first stays one.
  const used = aura("", "The ember flares. At the end of each of the ember's turns", "action");
  assert.deepEqual([used.items.map(item => item.type), read(used)], [["action"], []]);
  // One turn's end, not each (a Giant Frog's swallowed target): still the Action it was.
  const next = aura("", "At the end of the ember's next turn");
  assert.deepEqual([next.items.map(item => item.type), read(next)], [["action"], []]);
});

test("an attack that attaches its creature: a hold, its damage on its creature's turns, a Detach, and no such attack meanwhile", () => {
  const leech = (freed=" The target or a creature within 5 feet of it can detach the leech as an action.") => convertItem({...feat("Sucker",
    "<p>Hit: 4 (1d8) Piercing damage, and the leech attaches to the target. While attached, the leech can't make Sucker attacks, and the target "
    + "takes 3 (1d6) Necrotic damage at the start of each of the leech's turns. The leech can detach itself by spending 5 feet of its movement."
    + `${freed}</p>`, [activity("attack", "", {attack: {type: {value: "melee", classification: "weapon"}, ability: "str"}, range: {value: "5", units: "ft", override: false},
      damage: {parts: [{number: 1, denomination: 8, types: ["piercing"], bonus: ""}]}}),
    activity("damage", "Attached", {activation: {type: "turnStart", override: false, condition: ""}, target: {override: false, template: {}, affects: {}},
      damage: {parts: [{number: 1, denomination: 6, types: ["necrotic"], bonus: ""}]}})])}, options);
  const {items: [attack, detach, ...more], notes} = leech();
  const {definition, ruleElements: [drain]} = attack.system;
  assert.deepEqual([more, notes], [[], []]);
  assert.deepEqual([definition.effects.map(effect => [effect.slug, effect.stack, effect.metadata]), definition.requires],
    [[["attached", "separate", {escapeDC: "none", escapeByOthers: true, endsWhen: "sourceDies", carriesGiver: true}]], {not: {equals: {path: "holding.attached", value: true}}}]);
  assert.deepEqual([drain.data.event, drain.data.around, drain.data.action.damage[0].damageType],
    ["turn.started", {condition: "attached", from: "it"}, "necrotic"]);
  assert.deepEqual([detach.system.definition.costs, detach.system.definition.targeting.sourceCondition, detach.system.definition.ends],
    [{allOf: [{capability: "movement", amount: 5}]}, attack.system.definition.id, {statuses: [attack.system.definition.id], fromSource: true}]);
  for ( const {system} of [attack, detach] ) assert.equal(validateActionDefinition(system.definition).ok, true);
  // Nobody said to pull it off: no hold read, and its damage stays an Action.
  const bare = leech("").items;
  assert.deepEqual([bare.length, bare[0].system.definition.effects, bare[1].system.definition.damage[0].damageType], [2, undefined, "necrotic"]);
});

test("a recharge on Initiative says which part of it is left by hand", () => {
  const recharge = formula => {
    const document = feat("Battle Breath", "<p>When you roll Initiative, you regain all uses.</p>", [activity("heal", "Roll Initiative",
      {activation: {type: "special", condition: "rolling initiative"}, consumption: {targets: [{type: "itemUses", value: "-3"}]},
        healing: {custom: {enabled: true, formula}, types: ["healing"]}})]);
    document.system.uses = {max: "3", spent: 0, recovery: [{period: "lr", type: "recoverAll"}]};
    return convertItem(document, options);
  };
  const healing = result => result.items[0].system.ruleElements.find(rule => rule.data.event === "initiative.rolled").data.action.healing;
  const unread = recharge("@bogus.path + 1d6");
  assert.equal(healing(unread), undefined);
  assert.deepEqual(unread.notes, ['healing: custom formula "@bogus.path + 1d6" not converted']);
  const read = recharge("1d6");
  assert.equal(healing(read).length, 1);
  assert.deepEqual(read.notes, []);
});
