import {test} from "node:test";
import assert from "node:assert/strict";
import {basesOf, passiveChanges, toDnd5e, typeLine, usesOf, withOwnTraits} from "../scripts/content/saddlebag-to-dnd5e.mjs";
import {convertItem, effectRules, nameIndex} from "../scripts/content/dnd5e-to-wildpath.mjs";
import {validateActionDefinition} from "../module/helpers/action-definitions.mjs";

// Made-up items in the book's set phrases, not its text.
const blade = (name, value, denomination) => ({name, type: "weapon", system: {type: {value, baseItem: name.toLowerCase()}, weight: {value: 3, units: "lb"},
  range: {value: null, long: null, reach: null, units: "ft"}, properties: [], damage: {base: {number: 1, denomination, types: ["slashing"], bonus: ""}, versatile: {}}}});
const armor = (name, value) => ({name, type: "equipment", system: {type: {value, baseItem: name.toLowerCase()}, weight: {value: 10, units: "lb"}, armor: {value: 14}, properties: []}});
const gear = {longsword: blade("Longsword", "martialM", 8), greatsword: blade("Greatsword", "martialM", 6), dagger: blade("Dagger", "simpleM", 4),
  plate: armor("Plate", "heavy"), leather: armor("Leather", "light"), shield: armor("Shield", "shield")};
const spells = {fireball: {name: "Fireball", uuid: "Compendium.dnd5e.spells24.Item.fireball00000000"}};
const make = (type, ...paragraphs) => toDnd5e({name: "Test Thing", type, page: 7, html: paragraphs.map(text => `<p>${text}</p>`).join("")}, {gear, spells, book: "Test Book"});
const activities = document => Object.values(document.system.activities);
const extra = document => activities(document)[0].damage.parts.map(part => `${part.number}d${part.denomination} ${part.types}`);
const offers = document => activities(document).filter(entry => entry.type === "damage");

test("a type line gives its kind, bases, rarity and attunement", () => {
  const line = typeLine("Weapon (longsword or dagger), very rare (requires attunement by a paladin)");
  assert.deepEqual([line.kind, line.rarity, Boolean(line.attunement)], ["weapon", "veryRare", true]);
  assert.deepEqual(basesOf(line, gear), ["longsword", "dagger"]);
  assert.deepEqual(make("Weapon (longsword or dagger), rare", "A blade.").map(entry => entry.name), ["Test Thing (Longsword)", "Test Thing (Dagger)"]);
  assert.throws(() => typeLine("just a sentence"), /Not a type line/);
});

test("charges and their recovery", () => {
  assert.deepEqual(usesOf("The wand has 7 charges. It regains 1d6 + 1 expended charges daily at dawn."), {max: "7", recovery: [{period: "dawn", type: "formula", formula: "1d6+1"}]});
  assert.deepEqual(usesOf("It has 3 charges. It regains all expended charges daily at dusk."), {max: "3", recovery: [{period: "dusk", type: "recoverAll"}]});
  assert.equal(usesOf("It has no magic left."), null);
});

test("extra damage is every hit's only when no condition limits it", () => {
  const sword = text => make("Weapon (longsword), rare", text)[0];
  assert.deepEqual(extra(sword("When you hit with an attack using this magic sword, the target takes an extra 1d6 fire damage.")), ["1d6 fire"]);
  assert.deepEqual(extra(sword("The longsword deals an extra 1d6 poison damage to any creature hit by it.")), ["1d6 poison"]);
  for ( const text of ["The first target you hit with the sword on each of your turns takes an extra 1d6 fire damage from the attack.",
    "When you hit a creature that's missing any of its hit points with this sword, it takes an extra 1d6 fire damage.",
    "When you hit a creature that's made of metal, the target takes an extra 1d6 fire damage.",
    "A creature hit with the sword takes an extra 1d6 fire damage from the attack, unless it is asleep.",
    "The sword deals an extra 1d6 fire damage to any fiend it hits.",
    "Any fey hit with this weapon takes an extra 1d6 fire damage from the attack."] ) {
    const document = sword(text);
    assert.deepEqual(extra(document), [], text);
    assert.equal(offers(document).length, 1, text);
  }
  assert.match(offers(sword("The first target you hit with the sword on each of your turns takes an extra 1d6 fire damage."))[0].activation.condition, /^Once per turn/);
  // What another use's own hit deals is not this weapon's.
  assert.equal(offers(sword("On a hit, the target takes an extra 4d6 fire damage.")).length, 0);
});

test("a conditional extra damage converts to an offer on that weapon's own hits", () => {
  const [document] = make("Weapon (longsword), rare", "The first target you hit with the sword on each of your turns takes an extra 1d6 fire damage.");
  const {items} = convertItem(document, {scales: {}, names: nameIndex([document]), licensed: () => true, book: "Test Book", images: ["icons/"], spells: {}, weapons: {}});
  const actions = items.filter(entry => entry.type === "action").map(entry => entry.system.definition);
  assert.ok(actions.every(definition => validateActionDefinition(definition).ok));
  const attack = actions.find(definition => definition.attack), offer = actions.find(definition => !definition.attack);
  assert.ok(attack.tags.includes("hit:test-thing"));
  assert.equal(attack.damage.length, 1);
  assert.equal(offer.damage[0].damageType, "fire");
  const rules = JSON.stringify(items.flatMap(entry => entry.system.ruleElements ?? []));
  assert.match(rules, /hit:test-thing/);
});

test("a use reads its cost, charges, save, area and damage", () => {
  const [document] = make("Wondrous item, rare (requires attunement)", "This orb has 5 charges. It regains all expended charges daily at dawn.",
    "<strong><em>Burst.</em></strong> While holding the orb, you can use an action to expend 2 of its charges. Each creature in a 20-foot-radius sphere must make a DC 15 Dexterity saving throw. A creature takes 4d6 fire damage on a failed save, or half as much damage on a successful one.");
  const [burst] = activities(document);
  assert.deepEqual([burst.type, burst.name, burst.activation.type, burst.consumption.targets[0].value, burst.save.dc.formula, burst.save.ability, burst.damage.onSave, burst.target.template.size],
    ["save", "Burst", "action", "2", "15", ["dex"], "half", "20"]);
  assert.deepEqual([document.system.uses.max, document.system.attunement, document.system.rarity], ["5", "required", "rare"]);
});

test("a spell is cast from an item, not when its text only names it", () => {
  const casts = text => activities(make("Wondrous item, rare", text)[0]).filter(entry => entry.type === "cast");
  const [cast] = casts("You can use an action to cast the <em>fireball</em> spell (save DC 15) from it. It can't be used this way again until the next dawn.");
  assert.deepEqual([cast.spell.uuid, cast.spell.challenge.save, cast.uses.max, cast.uses.recovery[0].period], [spells.fireball.uuid, 15, "1", "dawn"]);
  assert.equal(casts("It ends early if targeted by the <em>fireball</em> spell.").length, 0);
});

test("only what an item always gives is a passive effect", () => {
  const changes = (...paragraphs) => passiveChanges(paragraphs.map(text => `<p>${text}</p>`).join("")).map(change => `${change.key.replace("system.", "")}=${change.value}`);
  assert.deepEqual(changes("While wearing this cloak, you have resistance to cold and fire damage."), ["traits.dr.value=cold", "traits.dr.value=fire"]);
  assert.deepEqual(changes("You gain a +1 bonus to AC and saving throws while wearing these gloves."), ["attributes.ac.bonus=+1", "bonuses.abilities.save=+1"]);
  assert.deepEqual(changes("You can use an action to turn to stone. You have resistance to fire damage."), []);
  assert.deepEqual(changes("You have resistance to fire damage until the end of your next turn."), []);
  assert.deepEqual(changes("Choose one of the following options daily at dawn.", "<strong><em>Sand.</em></strong> You gain resistance to fire damage."), []);
  assert.deepEqual(changes("<strong><em>Curse.</em></strong> You have resistance to fire damage."), []);
});

test("a publisher's machine-made trait stays passive only when the text gives it to the holder", () => {
  const passive = (name, text) => withOwnTraits({system: {description: {value: `<p>${text}</p>`}}, effects: [{name, transfer: true, changes: []}]}).effects[0].transfer;
  assert.equal(passive("Resistance to Fire", "While holding this shield, you have a +1 bonus to AC as well as resistance to fire damage."), true);
  assert.equal(passive("Vulnerability to Psychic", "You are vulnerable to psychic damage."), true);
  assert.equal(passive("Immunity to Poison", "The ice has AC 12 and immunity to poison damage."), false);
  assert.equal(passive("Resistance to Cold", "Your attacks with it ignore resistance to cold damage."), false);
  assert.equal(passive("Resistance to Slashing", "For 1 hour, you gain resistance to slashing damage."), false);
  assert.equal(passive("Movement Effect", "On a success, its speed is halved instead."), false);
  assert.equal(passive("A Hand-Named Effect", "Anything."), true);
});

test("changes written for helper modules become rules only where one says exactly the same", () => {
  const rules = (changes, statuses=[]) => {
    const notes = [];
    const made = effectRules({name: "Test", statuses, changes: Object.entries(changes).map(([key, value]) => ({key, value, mode: 0}))}, notes);
    return [made.map(({type, data, predicate}) => [type, ...Object.values(data), ...(predicate ? [predicate] : [])]), notes.length];
  };
  assert.deepEqual(rules({"system.attributes.movement.all": "*0"}), [[["ResourceCap", ["movement"], 0]], 0]);
  assert.deepEqual(rules({"system.attributes.movement.all": "/2"}), [[["Modifier", ["speed.multiplier"], "untyped", 0.5]], 0]);
  assert.deepEqual(rules({"system.attributes.movement.all": "-10"}), [[["Modifier", ["resources.movement.max", "speed"], "untyped", -10]], 0]);
  // "30" may set it or add to it.
  assert.deepEqual(rules({"system.attributes.movement.all": "30"}), [[], 1]);
  assert.deepEqual(rules({"flags.midi-qol.disadvantage.attack.all": "1"}), [[["RollMode", ["attack"], "disadvantage"]], 0]);
  assert.deepEqual(rules({"flags.midi-qol.grants.disadvantage.attack.rsak": "1"}), [[["RollMode", ["attacked"], "disadvantage", {tagsAll: ["spell", "ranged"]}]], 0]);
  assert.deepEqual(rules({"flags.midi-qol.advantage.skill.prc": "1", "flags.midi-qol.disadvantage.ability.save.dex": "1"}),
    [[["RollMode", ["check.perception"], "advantage"], ["RollMode", ["save.agility"], "disadvantage"]], 0]);
  assert.deepEqual(rules({"flags.chris-premades.CR.poisoned": "1"}), [[["RollMode", ["save"], "advantage", {tagsAny: ["against:poisoned"]}]], 0]);
  assert.deepEqual(rules({"flags.midi-qol.grants.advantage.attack.all": "computeDistance(a, b) <= 5"}), [[], 1]);
  // Its own condition does these already.
  assert.deepEqual(rules({"flags.midi-qol.disadvantage.attack.all": "1", "flags.midi-qol.grants.advantage.attack.all": "1"}, ["blinded"]), [[], 0]);
  assert.deepEqual(rules({"ATL.preset": "torch", "ATL.light.color": "#ff8800"}), [[["GrantLight", 20, 40]], 0]);
  assert.deepEqual(rules({"ATL.light.bright": "15", "ATL.light.dim": "30", "ATL.light.angle": "60"}), [[["GrantLight", 15, 30, 60]], 0]);
  // A black light is darkness.
  assert.equal(rules({"ATL.light.bright": "10", "ATL.light.color": "#000000"})[0].length, 0);
});

test("a cast with a dead link is the spell its own name casts", () => {
  const spell = {_id: "testspell0000001", name: "Fireball", type: "spell", system: {level: 3, source: {rules: "2024"}, properties: [], activation: {type: "action"},
    range: {value: "150", units: "ft"}, target: {template: {type: "sphere", size: "20", units: "ft"}, affects: {type: "creature"}}, description: {value: ""},
    activities: {a: {_id: "a", type: "save", activation: {type: "action"}, save: {ability: ["dex"], dc: {calculation: "spellcasting"}}, damage: {onSave: "half", parts: [{number: 8, denomination: 6, types: ["fire"]}]}}}}};
  const cast = name => ({_id: "testring00000001", name: "Test Ring", type: "equipment", system: {source: {rules: "2014"}, type: {value: "ring"}, description: {value: ""},
    activities: {a: {_id: "a", type: "cast", name, activation: {type: "action"}, spell: {uuid: "Compendium.gone.pack.nothing", level: 3, challenge: {}}, consumption: {targets: []}}}}});
  const notes = name => convertItem(cast(name), {scales: {}, names: {}, licensed: () => true, book: "Test Book", images: ["icons/"], spells: {[spell._id]: spell}, weapons: {}})
    .items.flatMap(entry => entry.flags.wildpath.conversion.notes);
  assert.equal(notes("Cast Fireball").some(note => note.startsWith("cast: its spell was not found")), false);
  assert.equal(notes("Fireball at will").some(note => note.startsWith("cast: its spell was not found")), true);
});

test("a weapon that gives its holder something is gear that brings its Actions", () => {
  const convert = text => { const [document] = make("Weapon (longsword), rare (requires attunement)", text);
    return convertItem(document, {scales: {}, names: {}, licensed: () => true, book: "Test Book", images: ["icons/"], spells: {}, weapons: {}}).items; };
  const items = convert("While holding this sword, you have resistance to fire damage.");
  const gear = items.find(entry => entry.type === "gear");
  assert.deepEqual([gear.system.active, gear.system.attunement, gear.system.ruleElements.map(rule => rule.type)], [false, "required", ["GrantResistance"]]);
  assert.deepEqual(gear.flags.wildpath.grants, items.filter(entry => entry.type === "action").map(entry => entry._id));
  assert.equal(new Set(items.map(entry => entry._id)).size, items.length);
  assert.equal(convert("A plain sword.").some(entry => entry.type === "gear"), false);
});
