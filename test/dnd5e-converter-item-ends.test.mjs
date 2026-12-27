import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync, readdirSync} from "node:fs";
import {convertItem, studiedScore} from "../scripts/content/dnd5e-to-wildpath.mjs";
import {automationTriggers} from "../module/adapters/foundry-v14-automation-dispatcher.mjs";
import {abilityScoreAfter, abilityScoreChangesFromRuleElements} from "../module/helpers/rule-elements.mjs";
import {planStagedActionResolution, resumeStagedActionResolution} from "../module/resolvers/action-pipeline-resolver.mjs";
import {poolChanges} from "../module/resolvers/resource-resolver.mjs";
import {validateActionDefinition} from "../module/helpers/action-definitions.mjs";
import {assertReads} from "./fixtures/converter-reads.mjs";

// Wave E C9 (item-lifecycle reads): what ends an item, read from wording into item rows, pool.changed and action.completed
// Triggers and a hold's escapeItem. Synthetic documents in dnd5e 6.x's shape (mechanics only); the wording is the SRD's.
const SRD = {license: "CC-BY-4.0", rules: "2024", book: ""};
const id = name => `test${name.replace(/\W/g, "")}`.padEnd(16, "0").slice(0, 16);
const activity = (_id, type, data={}) => ({_id, type, sort: 0, activation: {type: "action", override: false, condition: ""},
  range: {units: "self", override: false}, target: {override: false, prompt: true, template: {}, affects: {type: "self"}},
  effects: [], consumption: {targets: []}, duration: {units: "inst", override: false}, ...data});
const spends = (value="1") => ({targets: [{type: "itemUses", value, target: ""}]});
const equipment = (name, text, activities, uses={max: "7", spent: 0, recovery: []}) => convertItem({_id: id(name), name, type: "equipment",
  img: "icons/svg/item-bag.svg", effects: [], system: {source: SRD, identifier: name.toLowerCase().replace(/\W+/g, "-"),
    description: {value: `<p>${text}</p>`}, activities, uses, type: {value: "wondrous"}}});
const valid = definition => assert.deepEqual(validateActionDefinition(definition).errors, [], definition.label);
const DESTROYED = {id: "destroyed", type: "item", item: "granting", outcome: "destroy", appliesTo: "source", withPool: true};
const ruleOf = (item, ruleId) => item.system.ruleElements.find(rule => rule.id === ruleId);

const wand = ending => equipment("Test Wand", `This wand has 7 charges. While holding it, you can expend 1 charge to zap. ${ending}`,
  {a: activity("actzap0000000000", "utility", {name: "Zap", consumption: spends()}),
    b: activity("actblast00000000", "utility", {name: "Blast", consumption: spends("2")})});

test("a last charge rolled on a d20 whose 1 destroys the item is a pool.changed Trigger beside each copy of its pool", () => {
  const result = wand("If you expend the wand's last charge, roll [[/r 1d20]]. On a 1, the wand crumbles into ashes and is destroyed.");
  const actions = result.items.filter(item => item.type === "action");
  assert.equal(actions.length, 2);
  const [zap, blast] = actions.map(item => ruleOf(item, "test-wand-last-charge"));
  // Identical on both, so the creature's Triggers answer once (wave E B23, S11).
  assert.deepEqual(zap, blast);
  const {data} = zap;
  assert.deepEqual([data.kind, data.event, data.triggerPredicate], ["automation", "pool.changed", {all: [
    {equals: {path: "event.data.resourceId", value: "test-wand"}}, {equals: {path: "event.data.to", value: 0}}]}]);
  assert.deepEqual([data.action.draw, data.action.effects], [{choiceId: "last-charge", formula: "1d20"}, [DESTROYED]]);
  assert.deepEqual(data.action.configuration[0].effects[0].keep, {"roll-1": ["destroyed"], "roll-2-20": []}, "destroyed on a 1 only");
  assert.deepEqual(data.action.configuration[0].options.map(option => option.range), [[1, 1], [2, 20]]);
  valid(data.action);
  assert.deepEqual(result.notes.filter(note => note.startsWith("last charge")), []);
  // Each verb the SRD uses for its end: a Staff of Healing's, a Staff of Swarming Insects', a Rod of Resurrection's.
  for ( const ending of ["the staff vanishes in a flash of light, lost forever", "a swarm of insects consumes and destroys the staff, then disperses",
    "the rod disappears in a harmless burst of radiance"] ) {
    assert.ok(ruleOf(wand(`If you expend the last charge, roll 1d20. On a 1, ${ending}.`).items.find(item => item.type === "action"),
      "test-wand-last-charge"), ending);
  }
});

test("a last charge destroying the item with no roll is the same Trigger without a draw (a Scarab, a Talisman)", () => {
  for ( const ending of ["The scarab crumbles into powder and is destroyed when its last charge is expended.",
    "When you expend the last charge, the talisman disperses into motes of golden light and is destroyed."] ) {
    const {data} = ruleOf(wand(ending).items.find(item => item.type === "action"), "test-wand-last-charge");
    assert.deepEqual([data.action.draw, data.action.configuration, data.action.effects], [undefined, undefined, [DESTROYED]], ending);
    valid(data.action);
  }
});

const NONMAGICAL = {id: "nonmagical", type: "item", item: "granting", outcome: "nonmagical", appliesTo: "source"};
const RECHARGED = formula => ({id: "recharged", type: "item", item: "granting", outcome: "recharge", appliesTo: "source", amount: {formula}});

test("a last charge making the item nonmagical on a 1, regaining charges on a 20, or nonmagical with no roll, is its Trigger's item rows", () => {
  // Each read: its d20's options (label: rows kept) and its rows, or its rows alone with no roll; null with no Trigger.
  const read = text => {
    const result = wand(text);
    assert.deepEqual(result.notes.filter(note => note.startsWith("last charge")), [], text);
    const action = ruleOf(result.items.find(item => item.type === "action"), "test-wand-last-charge")?.data.action;
    if ( action ) valid(action);
    const choice = action?.configuration?.[0];
    return action ? {kept: choice ? Object.fromEntries(choice.options.map(option => [option.label, choice.effects[0].keep[option.id]])) : null,
      effects: action.effects} : null;
  };
  assertReads(read, {
    reads: [
      {name: "a 1 only (Striking)", text: "If you expend the last charge, roll [[/r 1d20]]. On a 1, the staff becomes a nonmagical Quarterstaff.",
        expected: {kept: {"1": ["nonmagical"], "2-20": []}, effects: [NONMAGICAL]}},
      {name: "a 1 and a 20 (Power)", text: "If you expend the last charge, roll 1d20. On a 1, the staff retains its +2 bonus to attack rolls and"
        + " damage rolls but loses all other properties. On a 20, the staff regains [[/r 1d8 + 2]] charges.",
      expected: {kept: {"1": ["nonmagical"], "2-19": [], "20": ["recharged"]}, effects: [{...NONMAGICAL, keepAttack: true}, RECHARGED("1d8+2")]}},
      {name: "a 20 only (the Magi)", text: "If you expend the last charge, roll 1d20. On a 20, the staff regains 1d12 + 1 charges.",
        expected: {kept: {"1-19": [], "20": ["recharged"]}, effects: [RECHARGED("1d12+1")]}},
      {name: "no roll (the Ring)", text: "The ring becomes nonmagical when you use the last charge.", expected: {kept: null, effects: [NONMAGICAL]}},
      {name: "a 1 destroying it and a 20", text: "If you expend the last charge, roll 1d20. On a 1, the wand is destroyed. On a 20, it regains 3 charges.",
        expected: {kept: {"1": ["destroyed"], "2-19": [], "20": ["recharged"]}, effects: [DESTROYED, RECHARGED("3")]}}],
    misses: [{text: "The wand regains 1d6 + 1 expended charges daily at dawn."},
      {text: "If you expend the last charge, roll 1d20. On a 1, the wand sings."},
      {text: "The ring becomes nonmagical at dawn."}]});
  // A 20 whose charges are not dice and a whole number stays by hand, its 1 still read.
  const result = wand("If you expend the last charge, roll 1d20. On a 1, the wand is destroyed. On a 20, it regains half its charges.");
  assert.deepEqual(result.notes.filter(note => note.startsWith("last charge")), ["last charge: a 20 regaining charges is by hand"]);
  assert.deepEqual(ruleOf(result.items.find(item => item.type === "action"), "test-wand-last-charge").data.action.effects, [DESTROYED]);
});

/** dnd5e's split of one Action in two: its own activity and its others' save. */
const STRIKE = {
  a: activity("actbreak00000000", "damage", {name: "Retributive Strike", damage: {parts: []}}),
  b: activity("actbreaksave0000", "save", {name: "Retributive Strike: Save", activation: {type: "", override: false},
    target: {override: false, prompt: true, template: {type: "radius", size: "30", units: "ft"}, affects: {type: "creature"}},
    save: {ability: ["dex"], dc: {calculation: "", formula: "17"}},
    damage: {parts: [{number: 4, denomination: 6, types: ["force"], custom: {enabled: false}}], onSave: "half"}})};
const split = (name, paragraph) => equipment(name, paragraph, STRIKE, {max: "50", spent: 0, recovery: []});
const BREAK = "Retributive Strike. You can take a Magic action to break the staff over your knee or against a solid surface. The staff is"
  + " destroyed and releases its magic in an explosion that fills a 30-foot Emanation originating from itself.";

test("an Action whose paragraph says the item is destroyed destroys it as it is used (Retributive Strike)", () => {
  const result = split("Test Staff", BREAK);
  const strike = result.items.find(item => item.name === "Test Staff (Retributive Strike)");
  assert.deepEqual(strike.system.definition.effects, [DESTROYED]);
  assert.equal(strike.system.definition.save.ability, "agility");
  valid(strike.system.definition);
  assert.deepEqual(result.notes, ['"Retributive Strike": what it does to its user is by hand']);
  // Something else destroyed is not the item.
  const other = split("Test Staff", BREAK.replace("The staff is destroyed", "The wall is destroyed"));
  assert.equal(other.items.find(item => item.name === "Test Staff (Retributive Strike)").system.definition.effects, undefined);
  assert.deepEqual(other.notes, ['"Retributive Strike": what it does besides the others\' save (to its user, to the item) is by hand']);
});

const absorbing = (overfill, extra={}) => equipment("Test Magi Staff", `Spell Absorption. While holding the staff, you have Advantage on saving throws`
  + ` against spells. In addition, you can take a Reaction when another creature casts a spell that targets only you. If you do, the staff`
  + ` absorbs the magic of the spell, canceling its effect and gaining a number of charges equal to the absorbed spell's level. ${overfill}</p><p>${BREAK}`,
{c: activity("actabsorb0000000", "utility", {name: "Spell Absorption", activation: {type: "reaction", override: false},
  consumption: {scaling: {allowed: true, max: "9"}, targets: [{type: "itemUses", value: "-1", target: "", scaling: {mode: "amount"}}]}}),
...extra}, {max: "50", spent: 0, recovery: []});

test("a reaction overfilling its pool runs the item's named Action around its user (Spell Absorption's Retributive Strike)", () => {
  const result = absorbing("However, if doing so brings the staff's total number of charges above 50, the staff explodes as if you activated its"
    + " Retributive Strike (see below).", STRIKE);
  const absorb = result.items.find(item => item.name === "Test Magi Staff (Spell Absorption)");
  const strike = result.items.find(item => item.name === "Test Magi Staff (Retributive Strike)").system.definition;
  const {data} = ruleOf(absorb, "test-magi-staff-overfill");
  assert.deepEqual([data.event, data.triggerPredicate, data.around], ["pool.changed", {all: [
    {equals: {path: "event.data.resourceId", value: "test-magi-staff"}}, {atLeast: {path: "event.data.past", value: 1}}]},
  {radius: 30, affects: "others"}]);
  assert.deepEqual([data.action.save, data.action.damage, data.action.effects, data.action.costs],
    [strike.save, strike.damage, [DESTROYED], {allOf: []}]);
  valid(data.action);
  assert.ok(!result.notes.includes("reaction: an explosion past its most charges is by hand"));
  // The copy reaches others only, so what the named Action does to its user by hand stays noted on the reaction.
  assert.deepEqual(absorb.flags.wildpath.conversion.notes, ["reaction: what its explosion does to its user is by hand"]);
  // An overfill naming an Action the item does not have stays by hand.
  const missing = absorbing("If that brings it above 50 charges, the staff explodes as if you activated its Retributive Strike.");
  assert.equal(ruleOf(missing.items.find(item => item.type === "action"), "test-magi-staff-overfill"), undefined);
  assert.ok(missing.notes.includes("reaction: an explosion past its most charges is by hand"));
});

const HORN = "You can take a Magic action to blow the horn. Each use of the horn's magic has a 20 percent chance of causing the horn to explode."
  + " The explosion deals 10d6 Force damage to the user and destroys the horn.";
const horn = text => equipment("Test Horn", text, {
  a: activity("actblow000000000", "utility", {name: "Blow Horn"}),
  b: activity("actchance0000000", "utility", {name: "Roll for Explosion Chance", activation: {type: "", override: false},
    roll: {formula: "1d100cs<21", name: "Roll for Explosion Chance"}}),
  c: activity("actexplode000000", "damage", {name: "Explosion Damage", damage: {parts: [{number: 10, denomination: 6, types: ["force"],
    custom: {enabled: false}}]}})}, {max: "", recovery: []});

test("a chance of the item exploding on each use is an action.completed Trigger drawing it; its dnd5e parts are folded", () => {
  const result = horn(HORN);
  const actions = result.items.filter(item => item.type === "action");
  assert.deepEqual(actions.map(item => item.name), ["Test Horn (Blow Horn)"], "the explosion's own damage is no Action");
  const {data} = ruleOf(actions[0], "test-horn-blow-horn-explodes");
  assert.deepEqual([data.event, data.triggerPredicate], ["action.completed",
    {equals: {path: "event.data.actionDefinitionId", value: actions[0].system.definition.id}}]);
  assert.deepEqual([data.action.draw, data.action.damage, data.action.effects], [{choiceId: "explodes", formula: "1d100"},
    [{id: "explosion", expression: {type: "dice", number: 10, faces: 6}, damageType: "force"}], [DESTROYED]]);
  assert.deepEqual([data.action.configuration[0].options.map(option => option.range), data.action.configuration[0].effects[0].keep],
    [[[1, 20], [21, 100]], {explodes: ["explosion", "destroyed"], holds: []}]);
  valid(data.action);
  assert.ok(!result.notes.some(note => note.includes("Roll for Explosion Chance")), "its chance roll is the draw");
  // Another "percent chance" (Gust of Wind's, a Bag of Devouring's) explodes nothing; nor does a chance of something else exploding.
  for ( const text of ["Each time you use it there is a 20 percent chance that it fails.",
    HORN.replace("causing the horn to explode", "causing the cart to explode").replace("destroys the horn", "destroys the cart")] ) {
    const other = horn(text);
    assert.ok(other.items.some(item => item.name === "Test Horn (Explosion Damage)"), text);
    assert.ok(!other.items.some(item => (item.system.ruleElements ?? []).some(rule => rule.id?.endsWith("-explodes"))), text);
  }
});

const spell = (name, text, activities, effects=[]) => convertItem({_id: id(name), name, type: "spell", img: "icons/svg/item-bag.svg", effects,
  system: {source: SRD, identifier: name.toLowerCase().replace(/\W+/g, "-"), description: {value: `<p>${text}</p>`}, activities, level: 2,
    school: "trs", properties: ["vocal", "somatic"], preparation: {mode: "prepared"}, activation: {type: "action"},
    duration: {value: "1", units: "minute"}, range: {units: "ft", value: "60"}}});
const FEAR = "Each creature in a 30-foot Cone must succeed on a Wisdom saving throw or drop whatever it is holding and have the Frightened"
  + " condition for the duration.";
const fear = text => spell("Test Fear", text, {a: activity("actfear000000000", "save", {save: {ability: ["wis"], dc: {calculation: "spellcasting"}},
  target: {override: false, prompt: true, template: {type: "cone", size: "30", units: "ft"}, affects: {type: "creature"}},
  effects: [{_id: "efffrightened000"}], damage: {parts: []}})},
[{_id: "efffrightened000", name: "Frightened", statuses: ["frightened"], changes: [], transfer: false, duration: {seconds: 60}}]).items[0].system.definition;

test("a failed save dropping whatever its creature holds is a held drop row on a failure (Fear)", () => {
  const definition = fear(FEAR);
  assert.deepEqual(definition.effects.at(-1), {id: "drops", type: "item", item: "held", outcome: "drop", saveOutcomePolicy: "failure"});
  assert.equal(definition.effects[0].conditionId, "frightened");
  valid(definition);
  // Command's "drops whatever it is holding" is its turn-start status, not a save's outcome here.
  assert.ok(!fear(FEAR.replace("or drop whatever it is holding and have", "and has")).effects.some(effect => effect.type === "item"));
});

const HEAT = "Any creature in physical contact with the object takes 2d8 Fire damage when you cast the spell. If a creature is holding or"
  + " wearing the object and takes the damage from it, the creature must succeed on a Constitution saving throw or drop the object if it can."
  + " If it doesn't drop the object, it has Disadvantage on attack rolls and ability checks until the start of your next turn.";
const heat = text => spell("Test Heat", text, {
  a: activity("actheat000000000", "damage", {name: "Cast and Heat", range: {units: "ft", value: "60", override: false},
    target: {override: false, prompt: true, template: {}, affects: {type: "creature", count: "1"}},
    damage: {parts: [{number: 2, denomination: 8, types: ["fire"], custom: {enabled: false}}]}}),
  b: activity("actheatsave00000", "save", {name: "On Damage Save", activation: {type: "", override: true},
    save: {ability: ["con"], dc: {calculation: "spellcasting"}}, damage: {parts: []}})});

test("a heated object's save is its damage Actions' own: the Disadvantage on a held object's success or a worn one's any outcome", () => {
  const result = heat(HEAT);
  const definition = result.items.find(item => item.name === "Test Heat (Cast and Heat)").system.definition;
  assert.equal(definition.save.ability, "fortitude");
  assert.equal(definition.damage[0].saveOutcomePolicy, undefined, "the damage is full whatever the save");
  assert.deepEqual(definition.effects.map(effect => [effect.id, effect.saveOutcomePolicy ?? null, effect.duration.expiry,
    effect.ruleElements[0].data]), [["heated-held", "success", "sourceTurnStart", {domains: ["attack", "check"], mode: "disadvantage"}],
    ["heated-worn", null, "sourceTurnStart", {domains: ["attack", "check"], mode: "disadvantage"}]]);
  const choice = definition.configuration.find(entry => entry.id === "effect-choice");
  assert.deepEqual([choice.defaultValue, choice.effects[0].keep], ["effect-option-1",
    {"effect-option-1": ["heated-held"], "effect-option-2": ["heated-worn"]}]);
  valid(definition);
  assert.deepEqual(result.notes.filter(note => /On Damage Save|held object/u.test(note)), ["save: the held object dropped on a failure is by hand"]);
  // Without the wording the damage stays unsaved and its save is still a passive left by hand.
  const plain = heat(HEAT.replace(/ If a creature is holding.*$/u, ""));
  assert.equal(plain.items.find(item => item.name === "Test Heat (Cast and Heat)").system.definition.save, undefined);
});

// The reconverted SRD packs (convert-dnd5e-srd.mjs), read from packs/_source.
const PACKS = "packs/_source/srd-items";
const files = readdirSync(PACKS);
const read = prefix => JSON.parse(readFileSync(`${PACKS}/${files.find(file => file.startsWith(prefix))}`, "utf8"));
const lastCharges = item => (item.system.ruleElements ?? []).filter(rule => rule.id?.endsWith("-last-charge"));

test("a Manual or Tome read by the hour raises its score with its last hour, once, never above 30", () => {
  const TEXT = "If you spend 48 hours over a period of 6 days or fewer studying the book's contents and practicing its guidelines, your Wisdom increases by 2, to a maximum of 30.";
  assertReads(studiedScore, {reads: [{text: TEXT, expected: {hours: 48, ability: "wits", value: 2, maximum: 30}}],
    misses: [{text: "If you spend 48 hours studying the book, you learn to build a golem."}, {text: TEXT.replace("Wisdom", "Speed")},
      {text: "While this stone orbits your head, your Wisdom increases by 2, to a maximum of 20."}]});
  assert.equal(equipment("Test Tome", TEXT, {a: activity("actread000000000", "utility", {name: "Read", consumption: {...spends(), scaling: {allowed: true}}})})
    .items.some(item => lastCharges(item).length), false, "a pool of 7 is not its 48 hours");

  for ( const [prefix, ability] of [["manual-of-bodily-health-read", "fortitude"], ["manual-of-gainful-exercise-read", "might"], ["manual-of-quickness-of-action-read", "agility"],
    ["tome-of-clear-thought-read", "intellect"], ["tome-of-leadership-and-influence-read", "presence"], ["tome-of-understanding-read", "wits"]] ) {
    const book = read(prefix);
    const {definition, ruleElements: [{data: pool}]} = book.system;
    valid(definition);
    // Reading `hours` with `left` to go: the pool's change once it is paid, or null when it is refused.
    const reading = (hours, left=48) => {
      const planned = planStagedActionResolution({id: "read", actorSystem: {resources: {action: {value: 1, max: 1}}, pools: [{id: pool.resourceId, value: left, max: 48}]},
        action: {id: definition.id, type: "action", name: book.name, system: {definition}}, source: {actorId: "reader"}}).state;
      const {id: requestId, type} = planned.pendingRequests[0];
      const {state} = resumeStagedActionResolution({state: planned, response: {resolutionId: "read", requestId, type, value: {choices: {hours}}}});
      if ( state.status !== "ready-to-commit" ) return null;
      assert.deepEqual(state.mutationPlans.map(plan => plan.type), ["resourcePayment"], "nothing else happens as it is read");
      return poolChanges(state.mutationPlans[0].plan).find(entry => entry.resourceId === pool.resourceId).change;
    };
    assert.deepEqual([reading(1), reading(47), reading(48), reading(49), reading(2, 1)], [-1, -47, -48, null, null], prefix);

    const answers = to => automationTriggers({id: "reader", uuid: "Actor.reader", items: [{...book, id: book._id}], effects: [], statuses: new Set(), system: {pools: []}},
      {type: "pool.changed", data: {resourceId: pool.resourceId, from: 48, to, past: 0}});
    assert.deepEqual([answers(1).length, answers(0).length], [0, 1], "47 hours give nothing");
    const [{data: {action}}] = lastCharges(book);
    valid(action);
    const [row, ...others] = action.effects;
    assert.deepEqual([row.type, row.duration, others], ["effect", undefined, []]);
    const changes = abilityScoreChangesFromRuleElements([row]);
    assert.deepEqual([changes[0].ability, ...[14, 29, 30].map(score => abilityScoreAfter(score, changes))], [ability, 16, 30, 30]);
  }
});

test("the SRD's last charges, Retributive Strikes, overfill, Horn, Iron Bands, Fear and Heat Metal carry their reads", () => {
  // The d20 on every pool document of a wand or staff ending on a 1 or a 20.
  for ( const prefix of ["wand-of-fireballs-fireball", "wand-of-fear-command", "wand-of-fear-fear", "staff-of-healing-attack-dm",
    "staff-of-swarming-insects-attack-dm", "rod-of-resurrection-heal", "staff-of-the-magi-arcane-lock", "staff-of-power-fireball",
    "staff-of-striking-charge-damage", "staff-of-the-woodlands-awaken"] ) {
    assert.equal(lastCharges(read(prefix))[0]?.data.action.draw.formula, "1d20", prefix);
  }
  for ( const prefix of ["scarab-of-protection-dmg", "talisman-of-ultimate-evil-ultimate-end"] ) {
    assert.deepEqual(lastCharges(read(prefix))[0]?.data.action.effects, [DESTROYED], prefix);
  }
  const rows = prefix => lastCharges(read(prefix))[0]?.data.action.effects;
  assert.deepEqual(rows("staff-of-power-attack-dm"), [{...NONMAGICAL, keepAttack: true}, RECHARGED("1d8+2")]);
  assert.deepEqual(rows("staff-of-the-magi-attack-dm"), [RECHARGED("1d12+1")]);
  for ( const prefix of ["staff-of-striking-attack-dm", "staff-of-the-woodlands-attack-dm", "ring-of-three-wishes-wish"] ) {
    assert.deepEqual(rows(prefix), [NONMAGICAL], prefix);
  }
  assert.equal(lastCharges(read("ring-of-three-wishes-wish"))[0].data.action.draw, undefined, "the Ring's with no roll");
  for ( const prefix of ["staff-of-power-retributive-strike", "staff-of-the-magi-retributive-strike", "helm-of-brilliance-explosive-emanation"] ) {
    assert.deepEqual(read(prefix).system.definition.effects.at(-1), DESTROYED, prefix);
  }
  assert.equal(ruleOf(read("staff-of-the-magi-spell-absorption"), "staff-of-the-magi-overfill").data.around.radius, 30);
  assert.deepEqual(read("staff-of-the-magi-spell-absorption").flags.wildpath.conversion.notes,
    ["reaction: what its explosion does to its user is by hand"]);
  assert.ok(!files.some(file => file.startsWith("horn-of-blasting-explosion-damage")), "folded into Blow Horn's Trigger");
  assert.equal(ruleOf(read("horn-of-blasting-blow-horn"), "horn-of-blasting-blow-horn-explodes").data.action.draw.formula, "1d100");
  assert.equal(read("iron-bands-throw-bands").system.definition.effects[0].metadata.escapeItem, "destroy");
  for ( const prefix of ["fear-phbspl", "wand-of-fear-fear", "ring-of-animal-influence-fear"] ) {
    assert.equal(read(prefix).system.definition.effects.at(-1).type, "item", prefix);
  }
  for ( const prefix of ["heat-metal-cast-and-heat", "heat-metal-reheat"] ) {
    const definition = read(prefix).system.definition;
    assert.deepEqual([definition.save.ability, definition.effects.filter(effect => effect.appliesTo !== "source").map(effect => effect.id)],
      ["fortitude", ["heated-held", "heated-worn"]], prefix);
    valid(definition);
  }
});
