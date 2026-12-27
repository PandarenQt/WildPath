import {test} from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {assertReads} from "./fixtures/converter-reads.mjs";

// Only the globals needed to import the real ActiveEffect class; no Foundry schema emulation.
globalThis.ActiveEffect ??= class {
  get isSuppressed() { return false; }
  _onCreate() {}
  _onDelete() {}
};
const {default: WildPathActiveEffect} = await import("../module/documents/active-effect.mjs");
const {effectGrantedItems, keptItemRules} = await import("../module/helpers/effect-sources.mjs");
const {validateActionDefinition} = await import("../module/helpers/action-definitions.mjs");
const {createFoundryEnchantments} = await import("../module/adapters/foundry-v14-enchantments.mjs");
const {requiresContext} = await import("../module/helpers/combat.mjs");
const {evaluatePredicate} = await import("../module/helpers/predicates.mjs");
const {armorCategories, enchantmentDrops, exceptedArmor} = await import("../scripts/content/dnd5e-to-wildpath.mjs");

const srd = name => JSON.parse(fs.readFileSync(`packs/_source/srd-items/${name}`, "utf8"));
const MITHRAL_DROPS = [{type: "Modifier", domain: "speed"}, {type: "RollMode", domain: "check.stealth"}];

test("a working binding drops its Item's own rules of a type and domain (Mithral Armor on SRD Plate Armor)", () => {
  const plate = srd("plate-armor-phbarmPlateArmor.json");
  const binding = (extra={}, host={active: true}) => ({disabled: false, parent: {documentName: "Item", system: host},
    flags: {wildpath: {enchantment: {key: "mithral-armor", dropsRules: MITHRAL_DROPS, ...extra}}}});
  const worn = effects => ({system: {...plate.system, active: true}, effects});
  const ids = item => keptItemRules(item).map(rule => rule.id);
  assert.deepEqual(ids(worn([])), ["plate-armor", "plate-armor-strength", "plate-armor-stealth"], "plain Plate keeps its drawbacks");
  assert.deepEqual(ids(worn([binding()])), ["plate-armor"], "its AC stays; the Strength speed penalty and Stealth Disadvantage go");
  assert.deepEqual(ids(worn([{...binding(), disabled: true}])), ["plate-armor", "plate-armor-strength", "plate-armor-stealth"],
    "a disabled binding drops nothing");
  assert.deepEqual(ids(worn([binding({attunement: "required"})])).length, 3, "nor one needing attunement it lacks");
  const stealthOnly = binding({dropsRules: [{type: "RollMode", domain: "check.stealth"}]});
  assert.deepEqual(ids(worn([stealthOnly])), ["plate-armor", "plate-armor-strength"], "only the rules it names");
  assert.equal(keptItemRules(worn([])), plate.system.ruleElements, "an Item with no drops gives its own array back");
});

test("Heavy Armor worn by an armor-unhindered creature drops its Strength speed penalty and keeps the rest", () => {
  const plate = srd("plate-armor-phbarmPlateArmor.json");
  const worn = (armorUnhindered, armor=plate.system.armor, extra=[]) => keptItemRules({system: {...plate.system, armor, active: true,
    ruleElements: [...plate.system.ruleElements, ...extra]}, effects: [], actor: {system: {armorUnhindered}}}).map(rule => rule.id);
  assert.equal(plate.system.armor, "heavy");
  assert.deepEqual(worn(true), ["plate-armor", "plate-armor-stealth"]);
  assert.deepEqual(worn(false), ["plate-armor", "plate-armor-strength", "plate-armor-stealth"], "not unhindered");
  assert.deepEqual(worn(undefined), ["plate-armor", "plate-armor-strength", "plate-armor-stealth"], "not prepared");
  assert.deepEqual(worn(true, "medium"), ["plate-armor", "plate-armor-strength", "plate-armor-stealth"], "only Heavy Armor");
  const bonus = (id, value) => ({id, type: "Modifier", data: {domains: ["speed"], modifierType: "untyped", ...value}});
  assert.deepEqual(worn(true, "heavy", [bonus("swift", {value: 10}), bonus("fleet", {valueExpression: {type: "constant", value: 5}}),
    bonus("slow", {valueExpression: -5})]), ["plate-armor", "plate-armor-stealth", "swift", "fleet"], "a fixed Speed bonus is kept");
});

test("an enchantment's dropsRules and grantedActions are validated with it", () => {
  const definition = effect => ({schemaVersion: 1, id: "action:bind", label: "Bind", costs: {allOf: []}, targeting: {type: "self"},
    configuration: [{id: "item", type: "select-one", label: "Item", required: true, options: [], optionsFrom: {type: "gear", kinds: ["armor"]}}],
    enchant: {choiceId: "item", key: "bind", effects: [{name: "Bind", ruleElements: [], ...effect}]}});
  const paths = effect => validateActionDefinition(definition(effect)).errors.map(entry => entry.path);
  assert.deepEqual(paths({dropsRules: MITHRAL_DROPS}), []);
  assert.deepEqual(paths({dropsRules: [{type: "RollMode"}]}), ["enchant.effects.0.dropsRules"], "a drop names its domain");
  assert.deepEqual(paths({dropsRules: "speed"}), ["enchant.effects.0.dropsRules"]);
  assert.deepEqual(paths({grantedActions: [{name: "Leap", system: {definition: {}}}]}), []);
  assert.deepEqual(paths({grantedActions: [{name: " ", system: {definition: {}}}]}), ["enchant.effects.0.grantedActions.0.name"]);
  assert.deepEqual(paths({grantedActions: {name: "Leap"}}), ["enchant.effects.0.grantedActions"]);
});

const leap = {name: "Winding Leap", type: "action", system: {ruleElements: [], definition: {schemaVersion: 1, id: "action:winding-leap",
  label: "Winding Leap", costs: {allOf: [{capability: "bonus", amount: 1}]}, range: {type: "self"}, targeting: {type: "self"}}}};

test("the adapter keeps an enchantment effect's grantedActions and dropsRules on its binding", async () => {
  const created = [];
  const boots = {id: "boots", effects: [], createEmbeddedDocuments: async (type, data) => { created.push(...data); return data; }};
  const actor = {uuid: "Actor.a", system: {details: {level: 1}}, items: {get: id => (id === "boots" ? boots : null)}};
  const game = {user: {id: "gm"}, users: {activeGM: {id: "gm"}}, actors: [], scenes: []};
  const state = {actionDefinition: {id: "action:infuse", enchant: {choiceId: "item", key: "winding-path",
    effects: [{name: "Winding Path", ruleElements: [], grantedActions: [leap], dropsRules: MITHRAL_DROPS}]}},
  configuration: {choices: [{id: "item", value: "boots"}]}};
  await createFoundryEnchantments({game}).afterResolution({options: {actor}, state});
  const binding = created[0].flags.wildpath.enchantment;
  assert.deepEqual([binding.grantedActions, binding.dropsRules], [[leap], MITHRAL_DROPS]);
  created.length = 0;
  state.actionDefinition.enchant.effects = [{name: "Plain", ruleElements: []}];
  await createFoundryEnchantments({game}).afterResolution({options: {actor}, state});
  const plain = created[0].flags.wildpath.enchantment;
  assert.equal(("grantedActions" in plain) || ("dropsRules" in plain), false, "none written when it has none");
});

test("a binding's Actions go to its Item's holder, usable through a working binding, and leave with the binding or the Item", () => {
  const actor = {documentName: "Actor", created: [], deleted: [], items: [{id: "own", flags: {wildpath: {grantedByEffect: "other"}}}],
    async createEmbeddedDocuments(type, data, options) {
      this.created.push([type, data, options]);
      this.items.push(...data.map(entry => ({id: entry._id, flags: entry.flags})));
    },
    async deleteEmbeddedDocuments(type, ids) { this.deleted.push([type, ids]); }};
  const boots = {documentName: "Item", id: "boots", actor};
  const binding = Object.assign(Object.create(WildPathActiveEffect.prototype), {id: "infusion", name: "Winding Path", parent: boots,
    flags: {wildpath: {enchantment: {key: "winding-path", grantedActions: [leap]}}}});
  const {items, refused} = effectGrantedItems(binding, {randomID: () => "leap"});
  assert.deepEqual(refused, []);
  assert.deepEqual(items[0].system.definition.requires, {equals: {path: "enchantedItems.boots.winding-path", value: true}},
    "greyed while its Item is unequipped or unattuned, as its binding's rules are");
  assert.deepEqual([items[0].flags.wildpath.grantedBy, items[0].flags.wildpath.grantedByEffect], ["boots", "infusion"],
    "its Item's (going with the Item) and its binding's (going with the binding)");

  const previous = {game: globalThis.game, foundry: globalThis.foundry};
  globalThis.game = {user: {id: "gm"}, i18n: {format: key => key, localize: key => key}};
  globalThis.foundry = {...previous.foundry, utils: {...previous.foundry?.utils, randomID: () => "leap"}};
  try {
    binding._onCreate({}, {}, "player");
    assert.equal(actor.created.length, 0, "only the creating client makes them");
    binding._onCreate({}, {}, "gm");
    assert.deepEqual(actor.created.map(([type, data, options]) => [type, data.map(entry => entry.name), options]),
      [["Item", ["Winding Leap"], {keepId: true}]]);
    binding._onDelete({}, "gm");
    assert.deepEqual(actor.deleted, [["Item", ["leap"]]], "its own only, not another effect's");
    const loose = Object.assign(Object.create(WildPathActiveEffect.prototype), {id: "loose", parent: {documentName: "Item", id: "x", actor: null},
      flags: binding.flags});
    loose._onCreate({}, {}, "gm");
    assert.equal(actor.created.length, 1, "an Item no creature holds gives none");
  } finally {
    Object.assign(globalThis, previous);
  }
});

test("enchantmentDrops reads the Item rules an enchantment's changes take away, and nothing else", () => {
  assertReads(enchantmentDrops, {reads: [
    {name: "Mithral Armor", text: [{key: "name", value: "Mithral {}", type: "override"}, {key: "system.strength", value: 0, type: "downgrade"},
      {key: "system.properties", value: "-stealthDisadvantage", type: "add"}], expected: MITHRAL_DROPS},
    {name: "a 2014 numeric mode", text: [{key: "system.strength", value: "0", mode: 5}], expected: [{type: "Modifier", domain: "speed"}]}
  ], misses: [
    {name: "a +1 armor", text: [{key: "system.armor.magicalBonus", value: 1, type: "add"}]},
    {name: "a Strength requirement raised", text: [{key: "system.strength", value: 15, type: "upgrade"}]},
    {name: "a blank Strength", text: [{key: "system.strength", value: "", type: "override"}]},
    {name: "Stealth Disadvantage added", text: [{key: "system.properties", value: "stealthDisadvantage", type: "add"}]},
    {name: "no changes", text: []}
  ]});
});

test("the SRD Mithral Armor binds a creature's armor and drops its drawbacks", () => {
  const action = srd("mithral-armor-dmgMithralArmor0.json");
  const validated = validateActionDefinition(action.system.definition);
  assert.equal(validated.ok, true, JSON.stringify(validated.errors));
  const {enchant, configuration} = validated.definition;
  assert.deepEqual(configuration.find(choice => choice.id === enchant.choiceId).optionsFrom, {type: "gear", kinds: ["medium", "heavy"], notBases: ["hide-armor"]});
  assert.deepEqual(enchant.effects.map(effect => [effect.ruleElements, effect.dropsRules]), [[[], MITHRAL_DROPS]]);
  assert.deepEqual(enchant.limit, {type: "constant", value: 1}, "one armor at a time");
  assert.deepEqual(action.system.definition.costs, {allOf: [{capability: "action", amount: 1}]}, "it still costs its Action");
  assert.deepEqual(action.flags.wildpath.conversion.notes, []);
});

test("the SRD Adamantine Armor makes a creature's armor one no hit on it is critical against", async () => {
  const {attackForcedOutcome} = await import("../module/helpers/combat-statistics.mjs");
  const {rollOutcomesFromRuleElements} = await import("../module/helpers/rule-elements.mjs");
  const {definition} = srd("adamantine-armor-dmgAdamantineArm.json").system;
  assert.equal(validateActionDefinition(definition).ok, true);
  assert.deepEqual(definition.configuration[0].optionsFrom, {type: "gear", kinds: ["medium", "heavy"], notBases: ["hide-armor"]});
  const {ruleElements} = definition.enchant.effects[0];
  const wearer = rules => ({getRollOutcomes: (domains, options={}) => rollOutcomesFromRuleElements([{ruleElements: rules}], {domains, ...options})});
  assert.deepEqual([attackForcedOutcome(wearer(ruleElements), {type: "melee"}), attackForcedOutcome(wearer([]), {type: "melee"})], ["no-critical", null]);
});

const holderActor = () => ({documentName: "Actor", created: [], deleted: [], items: [],
  async createEmbeddedDocuments(type, data, options) {
    this.created.push([type, data, options]);
    this.items.push(...data.map(entry => ({id: entry._id, flags: entry.flags})));
  },
  async deleteEmbeddedDocuments(type, ids) { this.deleted.push([type, ids]); }});

test("ending one copy's binding takes only that copy's Actions, though a copied Item's binding keeps its effect id", () => {
  const actor = holderActor();
  actor.items.push({id: "leap-a", flags: {wildpath: {grantedByEffect: "infusion", grantedBy: "boots-a"}}},
    {id: "leap-b", flags: {wildpath: {grantedByEffect: "infusion", grantedBy: "boots-b"}}});
  const binding = Object.assign(Object.create(WildPathActiveEffect.prototype), {id: "infusion", name: "Winding Path",
    parent: {documentName: "Item", id: "boots-a", actor}, flags: {wildpath: {enchantment: {key: "winding-path", grantedActions: [leap]}}}});
  const previous = globalThis.game;
  globalThis.game = {user: {id: "gm"}};
  try {
    binding._onDelete({}, "gm");
  } finally {
    globalThis.game = previous;
  }
  assert.deepEqual(actor.deleted, [["Item", ["leap-a"]]]);
});

test("a binding's Action saves at its creator's DC (fromSource reads enchantment.creatorRef)", () => {
  const artificer = {uuid: "Actor.artificer", system: {spellcasting: {modifier: 4}, attributes: {proficiency: 3}, details: {level: 6}}};
  const fromUuidSync = uuid => ((uuid === "Actor.artificer") ? artificer : null);
  const flash = {name: "Radiant Flash", type: "action", system: {ruleElements: [], definition: {...leap.system.definition, id: "action:flash",
    label: "Radiant Flash", save: {ability: "agility", dc: {fromSource: true, valueExpression: {type: "add",
      terms: [{type: "constant", value: 8}, {type: "proficiency-bonus"}, {type: "spellcasting-modifier"}]}}}}}};
  const binding = creatorRef => ({id: "infusion", name: "Radiant", parent: {documentName: "Item", id: "blade"},
    flags: {wildpath: {enchantment: {key: "radiant", creatorRef, grantedActions: [flash]}}}});
  const {items, refused} = effectGrantedItems(binding("Actor.artificer"), {fromUuidSync, randomID: () => "flash"});
  assert.deepEqual([refused, items[0].system.definition.save.dc], [[], {value: 15}], "8 + 3 + 4, the artificer's");
  assert.deepEqual(effectGrantedItems(binding(undefined), {fromUuidSync, randomID: () => "flash"}).refused,
    [{name: "Radiant Flash", reasonKey: "WILDPATH.NOTICE.GrantedActionNoGiver"}], "none without a creator to read");
});

test("a binding's Actions work through their own Item's binding, not another Item's of the same key", () => {
  const item = (id, suppressed) => ({id, effects: [{disabled: false, isSuppressed: suppressed, flags: {wildpath: {enchantment: {key: "infuse"}}}}]});
  const actor = {statuses: new Set(), effects: [], items: [item("boots", true), item("blade", false)], system: {}};
  const context = requiresContext(actor, {game: {}});
  const usable = id => evaluatePredicate({equals: {path: `enchantedItems.${id}.infuse`, value: true}}, context).ok;
  assert.deepEqual([usable("boots"), usable("blade")], [false, true], "the unequipped boots' Action greys though the blade's key works");
  assert.equal(context.enchantments.infuse, true, "the creature-wide key is unchanged");
});

test("an Item reaching a new holder brings its bindings' Actions (WildPathItem#_onCreate)", async () => {
  const previous = {Item: globalThis.Item, game: globalThis.game, foundry: globalThis.foundry};
  globalThis.Item = class { constructor(data) { Object.assign(this, data); } _onCreate() {} };
  globalThis.game = {user: {id: "gm"}, i18n: {format: key => key, localize: key => key}};
  globalThis.foundry = {...previous.foundry, utils: {...previous.foundry?.utils, randomID: () => "leap", parseUuid: () => null}};
  try {
    const {default: WildPathItem} = await import("../module/documents/item.mjs");
    const actor = holderActor();
    const binding = {id: "infusion", name: "Winding Path", flags: {wildpath: {enchantment: {key: "winding-path", grantedActions: [leap]}}}};
    const boots = new WildPathItem({id: "boots", documentName: "Item", name: "Boots", flags: {}, actor, effects: [binding]});
    binding.parent = boots;
    boots._onCreate({}, {}, "player");
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.equal(actor.created.length, 0, "only the creating client makes them");
    boots._onCreate({}, {}, "gm");
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.deepEqual(actor.created.map(([type, data]) => [type, data.map(entry => [entry.name, entry.flags.wildpath.grantedBy,
      entry.flags.wildpath.grantedByEffect])]), [["Item", [["Winding Leap", "boots", "infusion"]]]]);
  } finally {
    Object.assign(globalThis, previous);
  }
});

test("the SRD Luck Blade's binding hands Wish, with its charges, to whoever the bound weapon is handed to", async () => {
  const template = srd("luck-blade-luck-blade-dmgLuckBlade0000.json");
  assert.equal(fs.existsSync("packs/_source/srd-items/luck-blade-wish-kfkr2s16vqne6000.json"), false, "no Wish Item of its own");
  // A template's reaction (a Trigger on its Item) is not moved: Sword of Wounding's save stays its own, gated creature-wide.
  assert.deepEqual(srd("sword-of-wounding-sword-of-wounding-save-lycuamth6bi40000.json").system.definition.requires,
    {equals: {path: "enchantments.sword-of-wounding", value: true}});
  // The receiving creature binds its Longsword.
  const created = [];
  const sword = {id: "sword", effects: [], createEmbeddedDocuments: async (type, data) => { created.push(...data); return data; }};
  const receiver = {uuid: "Actor.receiver", system: {details: {level: 1}}, items: {get: id => (id === "sword" ? sword : null)}};
  const game = {user: {id: "gm"}, users: {activeGM: {id: "gm"}}, actors: [], scenes: []};
  await createFoundryEnchantments({game}).afterResolution({options: {actor: receiver},
    state: {actionDefinition: template.system.definition, configuration: {choices: [{id: "item", value: "sword"}]}}});
  const binding = {id: "luck", name: "Luck Blade", flags: created[0].flags};
  // The Longsword, with its binding, reaches another creature.
  const previous = {Item: globalThis.Item, game: globalThis.game, foundry: globalThis.foundry};
  globalThis.Item = class { constructor(data) { Object.assign(this, data); } _onCreate() {} };
  globalThis.game = {user: {id: "gm"}, i18n: {format: key => key, localize: key => key}};
  globalThis.foundry = {...previous.foundry, utils: {...previous.foundry?.utils, randomID: () => "wish", parseUuid: () => null}};
  try {
    const {default: WildPathItem} = await import("../module/documents/item.mjs");
    const holder = holderActor();
    const blade = new WildPathItem({id: "blade", documentName: "Item", name: "Longsword", flags: {}, actor: holder, effects: [binding]});
    binding.parent = blade;
    blade._onCreate({}, {}, "gm");
    await new Promise(resolve => setTimeout(resolve, 0));
    const [[, [wish]]] = holder.created;
    assert.equal(wish.name, "Luck Blade: Wish");
    assert.deepEqual(wish.system.definition.costs.allOf.map(cost => cost.capability), ["action", "luck-blade", "luck-blade-phbsplwish000000"],
      "its Action, a charge and its once-a-dawn use: never free");
    assert.deepEqual(wish.system.ruleElements.map(rule => [rule.data.resourceId, rule.data.maximum.value, rule.data.recovery]),
      [["luck-blade", 3, "none"], ["luck-blade-phbsplwish000000", 1, "longRest"]], "the pools it spends come with it");
    assert.deepEqual(wish.system.definition.requires, {equals: {path: "enchantedItems.blade.luck-blade", value: true}},
      "usable through the bound weapon's own binding (attuned, on its person)");
    assert.deepEqual([wish.flags.wildpath.grantedBy, wish.flags.wildpath.grantedByEffect], ["blade", "luck"], "it leaves with the weapon");
  } finally {
    Object.assign(globalThis, previous);
  }
});

test("armorCategories reads an armor enchantment's narrower categories, and nothing for any armor", () => {
  const item = subtitle => ({system: {description: {value: `<p><em>${subtitle}</em></p><p>Text.</p>`}}});
  assertReads(text => armorCategories(item(text)), {reads: [
    {text: "Armor (Any Medium or Heavy, Except Hide Armor), Uncommon", expected: ["medium", "heavy"]},
    {text: "Armor (Any Light), Rare", expected: ["light"]}
  ], misses: [
    {text: "Armor (Any Light, Medium, or Heavy), Rare"},
    {text: "Armor (Plate Armor), Legendary"},
    {text: "Wondrous Item, Uncommon"}
  ]});
  assert.deepEqual(armorCategories(item("Wondrous Item"), {categories: ["heavy", "shield"]}), ["heavy"], "restrictions.categories first");
});

test("exceptedArmor reads the base armors an armor enchantment's subtitle leaves out", () => {
  const item = subtitle => ({system: {description: {value: `<p><em>${subtitle}</em></p><p>Text.</p>`}}});
  assertReads(text => exceptedArmor(item(text)), {reads: [
    {text: "Armor (Any Medium or Heavy, Except Hide Armor), Uncommon", expected: ["hide-armor"]},
    {text: "Armor (Any Heavy, Except Ring Mail or Splint Armor), Rare", expected: ["ring-mail", "splint-armor"]}
  ], misses: [
    {text: "Armor (Any Medium or Heavy), Uncommon"},
    {text: "Armor (Plate Armor), Legendary"},
    {text: "Wondrous Item, Uncommon"}
  ]});
});
