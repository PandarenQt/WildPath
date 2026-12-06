import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync, readdirSync} from "node:fs";
import {convertItem} from "../scripts/content/dnd5e-to-wildpath.mjs";
import {validateActionDefinition} from "../module/helpers/action-definitions.mjs";

// Wave E C6b (srd-effect-reads R10): a use that rolls the table its item embeds is numberedDraw's roll, each table row an
// option. Synthetic documents in dnd5e 6.x's shape (mechanics only); the wording is the SRD's.
const SRD = {license: "CC-BY-4.0", rules: "2024", book: ""};
const id = name => `test${name.replace(/\W/g, "")}`.padEnd(16, "0").slice(0, 16);
const spends = {targets: [{type: "itemUses", value: "1", target: ""}]};
// dnd5e leaves a table result's activities passive (no activation).
const activity = (_id, type, data={}) => ({_id, type, sort: 0, activation: {type: "", override: false, condition: ""},
  range: {units: "self", override: false}, target: {override: false, prompt: true, template: {}, affects: {}}, effects: [],
  consumption: spends, duration: {units: "inst", override: false}, ...data});
const cast = (_id, spell) => activity(_id, "cast", {activation: {type: "", override: true, condition: ""},
  target: {override: false, prompt: true, template: {}, affects: {}}, spell: {uuid: `Compendium.dnd5e.spells24.Item.${spell}`,
    challenge: {attack: null, save: 15, override: true}, level: "2", properties: ["vocal"], spellbook: false, ability: ""}});
const spellDoc = (_id, name, target) => ({_id, name, type: "spell", img: "icons/svg/aura.svg", effects: [], system: {source: SRD,
  identifier: name.toLowerCase(), level: 2, school: "ill", properties: ["vocal"], activation: {type: "action"}, range: {units: "touch"},
  target, duration: {value: "1", units: "hour"}, description: {value: "<p>A creature you touch is changed.</p>"},
  activities: {a: {_id: "actspell00000000", type: "save", sort: 0,
    save: {ability: ["wis"], dc: {calculation: "spellcasting", formula: ""}}, damage: {onSave: "none", parts: []}, activation: {type: "action", override: false},
    range: {override: false}, target: {override: false, prompt: true, template: {}, affects: {}}, effects: [], consumption: {targets: [], spellSlot: true},
    duration: {override: false}}}}});
const SPELLS = {testSpellVeil0000: spellDoc("testSpellVeil0000", "Veil", {affects: {type: "creature", count: "1"}, template: {}}),
  testSpellGrow0000: spellDoc("testSpellGrow0000", "Grow", {affects: {type: "creature", count: "1"}, template: {}})};
const link = (spell, name) => `@UUID[Compendium.dnd5e.spells24.Item.${spell}]{${name}}`;
const table = rows => ({_id: "testWandTable001", name: "Test Wand Effects", formula: "1d20",
  results: rows.map(([range, description]) => ({name: "", range, description}))});
const ROWS = [[[1, 5], `Nothing happens at the chosen point of origin. Instead, you cast ${link("testSpellVeil0000", "Veil")} on yourself.`],
  [[6, 10], "Nothing happens at the chosen point of origin. Instead, a burst of light extends from you in a 10-foot Emanation."],
  [[11, 15], `You cast ${link("testSpellGrow0000", "Grow")} on the creature closest to the chosen point of origin.`],
  [[16, 20], "Nothing happens at the chosen point of origin. Instead, you take [[/damage 1d6 type=psychic]] damage."]];
const USE = "<p>This wand has 7 charges. While holding it, you can take a Magic action to expend 1 charge while choosing a point within"
  + " 120 feet of yourself. That location becomes the point of origin of a spell or other magical effect determined by rolling on the"
  + " Test Wand Effects table.</p><p>@Embed[Compendium.dnd5e.tables24.RollTable.testWandTable001 rollable caption=false]</p>";
const ACTIVITIES = {
  a: cast("actveil000000000", "testSpellVeil0000"),
  b: activity("actburst00000000", "save", {name: "Burst of Light (6-10)", target: {override: false, prompt: true,
    template: {type: "radius", size: "10", units: "ft"}, affects: {type: "creature"}}, save: {ability: "con", dc: {calculation: "", formula: "15"}},
  damage: {onSave: "none", parts: []}}),
  c: cast("actgrow000000000", "testSpellGrow0000")};
const wand = ({text=USE, rows=ROWS, activities=ACTIVITIES}={}) => convertItem({_id: id("Test Wand"), name: "Test Wand", type: "equipment",
  img: "icons/svg/item-bag.svg", effects: [], system: {source: SRD, identifier: "test-wand", description: {value: text}, activities,
    uses: {max: "7", spent: 0, recovery: []}, type: {value: "wand"}}}, {spells: SPELLS, rollTables: {testWandTable001: table(rows)}});
const valid = definition => assert.deepEqual(validateActionDefinition(definition).errors, [], definition.label);
const actions = result => result.items.filter(item => item.type === "action");
const byName = (result, name) => actions(result).find(item => item.name === name);

test("a use rolling its embedded table draws a row: a row's own Action runs when it needs no creature, the others are named", () => {
  const result = wand();
  const rolled = byName(result, "Test Wand");
  const [veil, burst, grow] = ["Test Wand: Veil", "Test Wand (Burst of Light (6-10))", "Test Wand: Grow"].map(name => byName(result, name));
  for ( const item of [rolled, veil, burst] ) valid(item.system.definition);
  // A row its draw does not run keeps no Action: on its own it would be its holder's pick of the result.
  assert.equal(grow, undefined);
  assert.deepEqual(rolled.flags.wildpath.grants, undefined);
  assert.deepEqual(result.items.find(item => item.type !== "action").flags.wildpath.grants,
    [veil, burst, rolled].map(item => item._id));
  const definition = rolled.system.definition;
  assert.deepEqual(definition.draw, {choiceId: "drawn", formula: "1d20"});
  assert.deepEqual(definition.configuration.at(-1).options, [
    {id: "veil", label: "Veil", range: [1, 5], useAction: veil.system.definition.id},
    {id: "burst-of-light", label: "Burst of Light", range: [6, 10], useAction: burst.system.definition.id},
    {id: "grow", label: "Grow", range: [11, 15]},
    {id: "16-20", label: "16–20", range: [16, 20]}], "a creature-targeted row and a text-only row are labels only");
  // The use: its Magic action and a charge, aimed at nobody but its user (the point of origin is by hand).
  const cost = {allOf: [{capability: "action", amount: 1}, {capability: "test-wand", amount: 1}]};
  assert.deepEqual([definition.costs, definition.targeting], [cost, {type: "self"}]);
  // Each row the draw runs keeps its own Action at the use's cost (Q26), though dnd5e leaves it passive.
  for ( const item of [veil, burst] ) assert.deepEqual(item.system.definition.costs, cost, item.name);
  // "you cast Veil on yourself": its user's alone.
  assert.deepEqual([veil.system.definition.targeting, veil.system.definition.range], [{type: "self"}, {type: "self"}]);
  assert.equal(burst.system.definition.area.shape, "emanation");
  assert.equal(burst.system.definition.save.dc.value, 15);
  const named = "draw: results Grow, 16–20 are named only; the GM applies them (the table's text)";
  assert.deepEqual(rolled.flags.wildpath.conversion.notes, [named]);
  assert.ok(result.notes.includes(named));
  for ( const item of [veil, burst] ) assert.ok(item.flags.wildpath.conversion.notes.includes("draw: what else its result's text says is by hand"));
  assert.equal(result.notes.some(note => note.includes("passive or triggered")), false);
});

test("a table draw needs the use's charge sentence, rows tiling the dice and a row with an Action; a spell two rows cast maps to neither", () => {
  const drawOf = result => actions(result).find(item => item.system.definition.draw);
  // "take a Magic action to draw a card" (a Deck of Illusions) spends no charge: its activities stay passive.
  const deck = wand({text: USE.replace("to expend 1 charge", "to draw a card")});
  assert.deepEqual([actions(deck).length, deck.notes.filter(note => note.includes("passive or triggered")).length], [0, 2]);
  // A gap in the rows (16-19 of a d20) leaves it as it was.
  const gap = wand({rows: [...ROWS.slice(0, 3), [[16, 19], "Nothing happens."]]});
  assert.equal(actions(gap).length, 0);
  // Veil in two rows: neither row is Veil's, and a draw with no row of its own is none.
  const twice = wand({rows: [ROWS[0], [[6, 10], `You cast ${link("testSpellVeil0000", "Veil")} on yourself.`], ROWS[2], ROWS[3]],
    activities: {a: ACTIVITIES.a}});
  assert.equal(drawOf(twice), undefined);
  // A cast whose row rolls more ("Roll [[/r 1d4]] to determine ...") is not that row's either.
  const rolls = wand({rows: [ROWS[0], ROWS[1], [[11, 15], `${ROWS[2][1]} Roll [[/r 1d4]] to determine its size.`], ROWS[3]]});
  assert.deepEqual(drawOf(rolls).system.definition.configuration.at(-1).options.map(option => option.label), ["Veil", "Burst of Light", "11–15", "16–20"]);
  // A cast no row is alone in (a Wand of Wonder's nested Fireball) stays passive: no Action of its holder's choosing.
  const nested = wand({rows: [ROWS[0], ROWS[1], [[11, 15], `Roll [[/r 1d2]]: on a 1 you cast ${link("testSpellGrow0000", "Grow")}`
    + ` on the creature closest; on a 2, ${link("testSpellVeil0000", "Veil")}.`], ROWS[3]]});
  assert.deepEqual(actions(nested).map(item => item.name), ["Test Wand: Veil", "Test Wand (Burst of Light (6-10))", "Test Wand"]);
  assert.ok(nested.notes.some(note => note.startsWith("\"cast\" is passive or triggered")), nested.notes.join("; "));
});

// The reconverted SRD packs (convert-dnd5e-srd.mjs), read from packs/_source.
const PACKS = "packs/_source/srd-items";
const files = readdirSync(PACKS);
const read = name => files.map(file => JSON.parse(readFileSync(`${PACKS}/${file}`, "utf8"))).find(item => (item.name === name) && (item.type === "action"));

test("the SRD Wand of Wonder draws its d100 table: Invisibility and the burst run, the rest are the GM's", () => {
  const rolled = read("Wand of Wonder");
  const {draw, configuration} = rolled.system.definition;
  const options = configuration.at(-1).options;
  assert.deepEqual([draw.formula, options.length, options[0].range[0], options.at(-1).range[1]], ["1d100", 18, 1, 100]);
  const running = options.filter(option => option.useAction).map(option => option.label);
  assert.deepEqual(running, ["Burst of Colorful Light", "Invisibility"]);
  assert.equal(options.find(option => option.label === "Gust of Wind").useAction, undefined);
  assert.equal(read("Wand of Wonder (Burst of Colorful Light (78-82))").system.definition.save.dc.value, 15);
  // A row placed at a chosen point keeps its cast passive, so the held wand never offers it at will.
  assert.equal(read("Wand of Wonder: Fireball"), undefined);
  assert.deepEqual(read("Wand of Wonder: Invisibility").system.definition.targeting, {type: "self"});
});
