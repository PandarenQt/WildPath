import {test} from "node:test";
import assert from "node:assert/strict";
import {validateActionDefinition} from "../module/helpers/action-definitions.mjs";
import {noteReason, realGapNotes} from "../module/helpers/conversion-notes.mjs";
import {convertItem, nameIndex} from "../scripts/content/dnd5e-to-wildpath.mjs";
import {clausesOf, READERS, readItemText} from "../scripts/content/item-text.mjs";
import {damagePart} from "../scripts/content/item-text/parse.mjs";

// Made-up items and sentences.
const use = (id, name, type="action", {spend=0, own=null}={}) => ({_id: id.padEnd(16, "0"), name, type: "utility", sort: 0, activation: {type, value: 1},
  consumption: {targets: spend ? [{type: "itemUses", target: "", value: String(spend)}] : own ? [{type: "activityUses", target: "", value: "1"}] : []},
  uses: own ? {spent: 0, max: own, recovery: [{period: "dawn", type: "recoverAll"}]} : {spent: 0, max: "", recovery: []}, duration: {units: "inst"},
  target: {template: {}, affects: {type: "self"}}, range: {units: "self"}, roll: {}});
/** An item converted without its text (so every use is by hand), then read with it. */
function read(html, activities, {type="equipment", charges="", change=() => {}}={}) {
  const document = {_id: "testthing0000000", name: "Test Thing", type, img: "icons/svg/item-bag.svg", effects: [], flags: {}, system: {
    description: {value: ""}, source: {book: "Test Book", rules: "2014"}, quantity: 1, weight: {value: 1, units: "lb"}, price: {value: 0, denomination: "gp"}, properties: ["mgc"], attunement: "",
    uses: {spent: 0, max: charges, recovery: charges ? [{period: "dawn", type: "recoverAll"}] : []}, activities: Object.fromEntries(activities.map(entry => [entry._id, entry])), type: {value: "trinket"}}};
  const converted = convertItem(document, {names: nameIndex([document]), licensed: () => true, book: "Test Book"});
  assert.equal(converted.ok, true);
  for ( const item of converted.items ) item.system.description = html;
  change(converted.items);
  const result = readItemText(document, converted);
  const actions = result.items.filter(item => item.type === "action");
  for ( const item of actions ) assert.equal(validateActionDefinition(item.system.definition).ok, true, item.name);
  return {actions, clauses: result.clauses, gear: result.items.find(item => item.type === "gear"), of: name => actions.find(item => item.name.includes(name))};
}
const pairs = ({clauses}) => clauses.filter(clause => clause.action).map(clause => [clause.action.replace(/^Test Thing \((.*)\)$/, "$1"), clause.text.slice(0, 40)]);
const notes = item => item.flags.wildpath.conversion.notes;
/** Runs with one more activated reader. */
function reading(reader, run) {
  READERS.activated.push({id: "test-reader", read: reader});
  try { return run(); } finally { READERS.activated.pop(); }
}
const GO = "teleport up to 30 feet to an unoccupied space you can see";

test("a use goes to the Action its property names, whatever else costs the same", () => {
  const found = read(`<p><strong>Hop.</strong> You can use an action to ${GO}.</p><p><strong>Hum.</strong> You can use an action to hum for 1 minute.</p>`, [use("hum", "Hum"), use("hop", "Hop")]);
  assert.deepEqual(pairs(found).map(([name]) => name), ["Hop", "Hum"]);
  assert.deepEqual(found.of("Hop").system.definition.teleport, {distance: 30});
  assert.equal(found.of("Hum").system.definition.teleport, undefined);
});

test("a use goes to the Action whose name its words say, else to none that says something else", () => {
  const text = "<p>You can use an action to whistle and call a paper bird to you for 1 minute.</p>";
  assert.deepEqual(pairs(read(text, [use("one", "Call Bird"), use("two", "Fold Boat")])), [["Call Bird", "You can use an action to whistle and cal"]]);
  assert.deepEqual(pairs(read(text, [use("two", "Fold Boat"), use("three", "Fold Hat")])), []);
  // Neither is named for it.
  assert.deepEqual(pairs(read(text, [use("one", "Call Bird"), use("two", "Bird")])), []);
});

test("Actions told apart by their charges, and one its publisher left the cost out of", () => {
  const text = `<p>You can use an action to expend 1 charge to hum for 1 minute. You can use an action to expend 2 charges to ${GO}.</p>`;
  const {of} = read(text, [use("one", "Not Today!", "action", {spend: 1}), use("two", "Not Here!", "action", {spend: 2})], {charges: "3"});
  assert.deepEqual([of("Not Today").system.definition.teleport, of("Not Here").system.definition.teleport], [undefined, {distance: 30}]);

  const free = read(`<p><strong>Spark.</strong> You can use a bonus action to expend 1 charge to ${GO}.</p>`, [use("free", "Spark", "active"), use("full", "Refill", "action", {spend: 3})], {charges: "3"}).of("Spark");
  assert.deepEqual(free.system.definition.costs.allOf, [{capability: "bonus-action", amount: 1}, {capability: "test-thing", amount: 1}]);
  assert.ok(!notes(free).some(note => note.startsWith("activation:")));
});

test("Actions of one name are numbered in their text's order, only when there is one for each use", () => {
  const text = "<p>You can use an action to hum for 1 minute.</p><p>You can use an action to tap the lid twice for 1 minute.</p>";
  const two = [use("b", "Test Thing 2"), use("a", "Test Thing")];
  assert.deepEqual(pairs(read(text, two)), [["Test Thing", "You can use an action to hum for 1 minut"], ["Test Thing 2", "You can use an action to tap the lid twi"]]);
  assert.deepEqual(pairs(read(text, [...two, use("c", "Test Thing 3")])), []);
});

test("another creature's use, one only followed and a noted roll are not matched", () => {
  assert.deepEqual(pairs(read("<p>A creature can leave the ring using an action to push for 1 minute.</p>", [use("one", "Test Thing")])), []);
  const [after] = clausesOf("<p>Whenever you use an action to sing, you can use a bonus action to hum for 1 minute.</p>");
  assert.equal(after.cost, "bonus-action");
  assert.deepEqual(pairs(read("<p>You can use an action to hum for 1 minute.</p>", [use("one", "Rolled a 1"), use("two", "Rolled a 20")])), []);
});

test("a drink's words are its use though they say no cost", () => {
  const [clause] = clausesOf("<p>When you drink this potion, you gain resistance to fire damage for 1 hour.</p>");
  assert.deepEqual([clause.kind, clause.uncosted, clause.cost, clause.outcome], ["activated", true, undefined, "gain resistance to fire damage for 1 hour."]);
  const {actions: [drink]} = read("<p>When you drink this potion, you gain resistance to fire damage for 1 hour.</p>", [use("drink", "Drink", "action", {spend: 1})], {type: "consumable", charges: "1"});
  assert.equal(drink.system.definition.effects.length, 1);
});

const SCALED = "<p>You can use an action to expend up to 3 charges to hurt yourself, taking 1d6 fire damage for each charge you expend.</p>";
test("chosen charges are offered with what they are, and read only with what each does", () => {
  const [clause] = clausesOf(SCALED);
  assert.deepEqual(clause.scaled, {min: 1, max: 3, per: "for each charge you expend"});
  assert.equal(clause.outcome, "hurt yourself, taking 1d6 fire damage for each charge you expend.");
  const run = (dice, scale) => reading(({scaled}) => (scaled ? {outcome: {targeting: {type: "self"}, damage: [damagePart(dice, "fire")]}, ...(scale ? {scale} : {})} : null),
    () => read(SCALED, [use("hurt", "Hurt", "action", {spend: 1})], {charges: "3"}).actions[0].system.definition);
  const scale = {componentIds: ["damage-1"], faces: 6};
  const definition = run("1d6", scale);
  assert.deepEqual(definition.costs.allOf, [{capability: "action", amount: 1}]);
  const [{min, max, effects}] = definition.configuration;
  assert.deepEqual([min, max, effects], [1, 3, [{type: "spendAmount", resourceId: "test-thing", componentIds: ["damage-1"], collection: "damage", faces: 6}]]);
  assert.equal(run("1d6", null).damage?.length ?? 0, 0, "a reader that says nothing of the charges");
  assert.equal(run("2d6", scale).damage?.length ?? 0, 0, "dice one charge does not give");
});

test("the options of a use are uses of their own, for the Actions of their names", () => {
  const text = `<p>You can use a bonus action to use one of the following properties.</p><p><strong>Hop.</strong> You ${GO}.</p><p><strong>Hum.</strong> You hum for 1 minute.</p>`;
  const found = read(text, [use("hop", "Hop", "bonus"), use("hum", "Hum", "bonus")]);
  assert.deepEqual(found.clauses.map(({property, offered, outcome, listed}) => [property, offered, outcome, listed?.option]),
    [["", false, "use one of the following properties.", undefined], ["Hop", true, `${GO}.`, "Hop"], ["Hum", true, "hum for 1 minute.", "Hum"]]);
  assert.deepEqual(found.of("Hop").system.definition.teleport, {distance: 30});
  // What the intro does besides, or charges no option names, is not known of an option.
  assert.equal(clausesOf(text.replace("use one of", "sing. When you do, choose one of").replace("properties", "effects"))[1].offered, false);
  assert.equal(clausesOf(text.replace("bonus action to", "bonus action to expend 1 or more charges to"))[1].offered, false);
});

test("a named property is only a title unless the text speaks of a form or a choice", () => {
  const offered = html => clausesOf(html).filter(clause => clause.property === "Warm Coat").map(clause => clause.offered);
  assert.deepEqual(offered("<p>This hat is blue.</p><p><strong>Warm Coat.</strong> You have resistance to cold damage.</p>"), [true]);
  assert.deepEqual(offered("<p>You can speak its command word to give it another shape.</p><p><strong>Warm Coat.</strong> You have resistance to cold damage.</p>"), [false]);
});

test("a sentence that opens a list is a clause of its own", () => {
  const clauses = clausesOf("<p>You can hum. You can use an action to hum for 1 minute, with these results:</p><p>You hum in cold weather.</p>");
  assert.deepEqual(clauses.map(({kind, joined=false}) => [kind, joined]), [["passive", false], ["activated", true]]);
});

test("a publisher's bookkeeping is named as that, never what may be a use", () => {
  const first = (html, name, options={}) => notes(read(html, [use("one", name, "action", options), use("two", "Sew", "reaction")]).of(name))[0];
  const hat = "<p>While wearing this hat, you have advantage on Dexterity (Stealth) checks.</p>";
  assert.equal(first(hat, "Test Thing"), "bookkeeping: its item's text names no use");
  assert.equal(first("<p>You can use a bonus action to hum for 1 minute.</p>", "Show in Chat"), "bookkeeping: it only shows its item's text in chat");
  for ( const [html, name, options] of [[hat, "Hide Well"], [hat, "Test Thing", {own: "1"}], ["<p>This hat hums. You can use a bonus action to hum for 1 minute.</p>", "Test Thing"], [hat, "Rolled a 1"], [hat, "Last Charge"]] ) {
    assert.match(first(html, name, options), /^not automated/, name);
  }
  assert.equal(noteReason("bookkeeping: its item's text names no use"), "bookkeeping use (nothing to automate)");
  assert.deepEqual(realGapNotes(["bookkeeping: its item's text names no use"]), []);
});

test("one word shared with an Action's name is no match, and one named for ending something only takes a use that ends it", () => {
  const fly = "<p>You can use an action to gain a flying speed of 30 feet for 1 minute. Light flickers around you.</p>";
  const {of, ...found} = read(fly, [use("dark", "Extinguish Light"), use("nap", "Nap")]);
  assert.deepEqual(pairs(found), []);
  assert.match(notes(of("Extinguish"))[0], /^not automated/);
  // Not even as its item's only by-hand Action and only use, nor by a later sentence that names it.
  assert.deepEqual(pairs(read("<p>You can use an action to hum for 1 minute. You can't extinguish the light.</p>", [use("dark", "Extinguish Light"), use("nap", "Nap", "bonus")])), []);
  assert.deepEqual(pairs(read("<p>You can use an action to extinguish the light for 1 minute.</p>", [use("dark", "Extinguish Light"), use("nap", "Nap", "bonus")])).map(([name]) => name), ["Extinguish Light"]);
});

/** An Action its publisher automated: it heals. */
const healing = (...entry) => ({...use(...entry), type: "heal", healing: {number: 1, denomination: 4, bonus: "", types: ["healing"], custom: {enabled: false, formula: ""}, scaling: {mode: "", number: 1}}});

test("a converted Action of another name takes no use by its cost, and leaves it to no other", () => {
  const hum = "<p>You can use an action to hum for 1 minute.</p>";
  const states = found => found.clauses.map(({action, state}) => [action?.replace(/^Test Thing \((.*)\)$/, "$1") ?? null, state]);
  assert.deepEqual(states(read(hum, [healing("mend", "Mend Friend"), use("nap", "Nap", "bonus")])), [[null, "unread"]]);
  assert.deepEqual(states(read(hum, [healing("mend", "Mend Friend"), use("two", "Test Thing")])), [[null, "unread"]]);
  assert.deepEqual(states(read(hum, [healing("hum", "Hum Softly"), use("nap", "Nap", "bonus")])), [["Hum Softly", "automated"]]);
});

test("a sentence only taken in with a use is no evidence of its Action", () => {
  const text = "<p>When a ranged attack misses you, you can use your reaction to gain 2d6 temporary hit points for 1 minute. The lid can mend a friend within 5 feet.</p>";
  const {clauses} = read(text, [healing("mend", "Mend Friend", "reaction"), use("nap", "Nap", "bonus")]);
  assert.match(clauses[0].text, /mend a friend/);
  assert.deepEqual([clauses[0].action, clauses[0].state], [null, "unread"]);
});

test("a use that must expend all charges is not a choice of how many", () => {
  const all = SCALED.replace("up to 3 charges", "all of its charges"), [clause] = clausesOf(all);
  assert.equal(clause.scaled.all, true);
  assert.equal(clausesOf(SCALED.replace("up to 3", "any number of"))[0].scaled.all, undefined);
  const {actions: [hurt]} = reading(({scaled}) => (scaled ? {outcome: {targeting: {type: "self"}, damage: [damagePart("1d6", "fire")]}, scale: {componentIds: ["damage-1"], faces: 6}} : null),
    () => read(all, [use("hurt", "Hurt", "action", {spend: 1})], {charges: "3"}));
  assert.equal(hurt.system.definition.configuration?.length ?? 0, 0);
  assert.match(notes(hurt)[0], /^not automated/);
});

test("what a conversion left out is no bookkeeping, and bookkeeping is noted on its own Action only", () => {
  const rest = {...use("one", "Test Thing"), consumption: {targets: [{type: "hitDice", target: "", value: "-1"}]}};
  const [left] = read("<p>This hat is soft. Its wearer wakes with one more Hit Die.</p>", [rest]).actions;
  assert.ok(notes(left).some(note => note.startsWith("consumption: hitDice")));
  assert.match(notes(left)[0], /^not automated/);

  // A consumable has no gear, so its first Action holds the item's notes.
  const {gear, of} = read("<p>You can use a bonus action to hum for 1 minute.</p>", [healing("mend", "Mend"), use("show", "Show in Chat")], {type: "consumable"});
  assert.equal(gear, undefined);
  assert.deepEqual([of("Mend"), of("Show")].map(item => notes(item).filter(note => note.startsWith("bookkeeping:")).length), [0, 1]);
});

test("a use that casts a spell is its Action's, never another's by its cost; a spell cast before is no such use", () => {
  const spark = items => { items.find(item => item.name.includes("Glow")).system.definition.tags = ["spell:spark"]; };
  const actionOf = (html, name, type) => read(html, [healing("glow", "Glow", "bonus"), use("hum", name, type)], {change: spark}).clauses.map(({action, state}) => [action, state]);
  assert.deepEqual(actionOf("<p>You can use an action to cast spark at will.</p>", "Test Thing", "action"), [[null, "automated"]]);
  assert.deepEqual(actionOf("<p>When you fail a save against a spark spell cast in this way, you can use your reaction to hum for 1 minute.</p>", "Hum", "reaction"), [["Test Thing (Hum)", "unread"]]);
});
