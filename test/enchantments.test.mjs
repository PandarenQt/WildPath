import {test} from "node:test";
import assert from "node:assert/strict";
import {enchantEffectFor, enchantmentsOf, enchantmentsPastLimit, createFoundryEnchantments} from "../module/adapters/foundry-v14-enchantments.mjs";
import {attunedCount, hostedRules, itemEffectSuppressed, unattunedOnArrival} from "../module/helpers/effect-sources.mjs";
import {actionDefinitionFromItem, validateActionDefinition} from "../module/helpers/action-definitions.mjs";
import {srdItem} from "./fixtures/packed.mjs";
import {setGlobals} from "./fixtures/restore-globals.mjs";
import {withGet} from "./fixtures/collection.mjs";

test("an enchantment's effect by level, and how many of its creator's oldest end past its limit", () => {
  const effects = [{name: "+1", level: {max: 9, class: "artificer"}, ruleElements: []}, {name: "+2", level: {min: 10, class: "artificer"}, ruleElements: []}];
  assert.equal(enchantEffectFor(effects, 2)?.name, "+1");
  assert.equal(enchantEffectFor(effects, 10)?.name, "+2");
  assert.equal(enchantEffectFor([{name: "any", ruleElements: []}], 1)?.name, "any", "no range: always");
  assert.equal(enchantmentsPastLimit([{at: 1}, {at: 2}], 2), 1, "a third with a limit of 2 ends the oldest");
  assert.equal(enchantmentsPastLimit([{at: 1}], 2), 0);
});

test("an Item's effect binds {{host}} to that Item; an Actor's effect keeps its rules", () => {
  const rules = [{type: "Modifier", predicate: {tagsAny: ["weapon:{{host}}"]}}];
  const onItem = {parent: {documentName: "Item", id: "sword"}, system: {ruleElements: rules}};
  assert.deepEqual(hostedRules(onItem)[0].predicate.tagsAny, ["weapon:sword"]);
  assert.equal(hostedRules(onItem), hostedRules(onItem), "bound once");
  assert.equal(hostedRules({parent: {documentName: "Actor", id: "a"}, system: {ruleElements: rules}}), rules);
});

test("an enchantment's Item choice: its creature's own gear of the kinds it suits", () => {
  const items = [
    {id: "sword", type: "gear", name: "Longsword", system: {}},
    {id: "plate", type: "gear", name: "Plate", system: {armor: "heavy"}},
    {id: "padded", type: "gear", name: "Padded", system: {armor: "light"}},
    {id: "board", type: "gear", name: "Shield", system: {armor: "shield"}},
    {id: "rope", type: "gear", name: "Rope", system: {}},
    {id: "bolts", type: "gear", name: "Bolts", system: {}, flags: {wildpath: {source: {subtype: "crossbowBolt"}}}},
    {id: "slash", type: "action", name: "Longsword", flags: {wildpath: {grantedBy: "sword"}}, system: {definition: {attack: {weapon: {base: "longsword"}}}}},
    {id: "dagger", type: "action", name: "Dagger", system: {definition: {attack: {weapon: {base: "dagger"}}}}},
    // An attack Plate's binding gives its holder does not make Plate a weapon.
    {id: "gauntlet", type: "action", name: "Gauntlet", flags: {wildpath: {grantedBy: "plate", grantedByEffect: "infusion"}},
      system: {definition: {attack: {weapon: {base: "unarmed"}}}}}
  ];
  const choice = kinds => ({schemaVersion: 1, id: "action:infuse", label: "Infuse", costs: {allOf: []}, targeting: {type: "self"},
    configuration: [{id: "item", type: "select-one", label: "Item", required: true, options: [], optionsFrom: {type: "gear", kinds}}]});
  const options = kinds => actionDefinitionFromItem({type: "action", actor: {items}, system: {definition: choice(kinds)}})
    .definition.configuration[0].options.map(option => option.value);
  assert.deepEqual(options(["weapon"]), ["sword", "dagger"], "gear granting an attack, and a weapon that is its attack");
  assert.deepEqual(options(["armor", "shield"]), ["plate", "padded", "board"]);
  assert.deepEqual(options(["medium", "heavy"]), ["plate"], "armor of a category (Mithral's Medium or Heavy): no Light, no Shield");
  assert.deepEqual(options([]), ["sword", "dagger", "plate", "padded", "board", "rope", "bolts"], "any Item");
  assert.deepEqual(options(["ammunition"]), ["bolts"], "magic ammunition goes on ammunition alone");
  assert.deepEqual(options(["other"]), ["rope", "bolts"], "a ring's or a wand's: no weapon, no armor");
});

test("a gear choice's notBases leaves out armor of those base items (Mithral's Except Hide Armor), and is validated", () => {
  const base = identifier => ({wildpath: {source: {identifier}}});
  const items = [
    {id: "hide", type: "gear", name: "Hide Armor", system: {armor: "medium"}, flags: base("hide-armor")},
    {id: "chain", type: "gear", name: "Chain Mail", system: {armor: "heavy"}, flags: base("chain-mail")},
    {id: "home", type: "gear", name: "Homemade Hauberk", system: {armor: "medium"}}
  ];
  const definition = optionsFrom => ({schemaVersion: 1, id: "action:mithral", label: "Mithral", costs: {allOf: []}, targeting: {type: "self"},
    configuration: [{id: "item", type: "select-one", label: "Item", required: true, options: [], optionsFrom}]});
  const options = optionsFrom => actionDefinitionFromItem({type: "action", actor: {items}, system: {definition: definition(optionsFrom)}})
    .definition.configuration[0].options.map(option => option.value);
  assert.deepEqual(options({type: "gear", kinds: ["medium", "heavy"], notBases: ["hide-armor"]}), ["chain", "home"],
    "Hide left out; Chain Mail and an Item with no base identifier offered");
  assert.deepEqual(options({type: "gear", kinds: ["medium", "heavy"]}), ["hide", "chain", "home"], "without the field, as before");
  assert.equal(validateActionDefinition(definition({type: "gear", kinds: ["medium"], notBases: ["hide-armor"]})).ok, true);
  assert.deepEqual(options({type: "gear", kinds: ["armor"], bases: ["chain-mail", "chain-shirt"]}), ["chain", "home"],
    "only a base it names (Elven Chain), and one with no base identifier");
  assert.equal(validateActionDefinition(definition({type: "gear", kinds: ["armor"], bases: "chain-mail"})).ok, false);
  // Weapons, by what their attack is made with.
  const weapon = (id, type, name) => ({id, type: "action", name: id, system: {definition: {attack: {type, weapon: {base: name}}}}});
  items.push(weapon("bow", "ranged", "longbow"), weapon("maul", "melee", "maul"), weapon("blade", "melee", "longsword"), weapon("home-club", "melee"));
  assert.deepEqual(options({type: "gear", kinds: ["weapon"], melee: true}), ["maul", "blade", "home-club"], "Any Melee Weapon (Flame Tongue)");
  assert.deepEqual(options({type: "gear", kinds: ["weapon"], bases: ["longsword", "rapier"]}), ["blade", "home-club"], "the weapons it names (Frost Brand)");
  for ( const notBases of ["hide-armor", [""], [3]] ) {
    const result = validateActionDefinition(definition({type: "gear", kinds: ["medium"], notBases}));
    assert.equal(result.ok, false, JSON.stringify(notBases));
    assert.ok(result.errors.some(entry => entry.path === "configuration.0.optionsFrom.notBases"), JSON.stringify(result.errors));
  }
});

test("a nonmagical weapon only (optionsFrom.magical: false): no magic item's, bound or for a while magic weapon (Q45, Q109)", () => {
  const attack = (id, base, data={}) => ({id, type: "action", name: base, system: {definition: {attack: {weapon: {base}}, ...data}}});
  const bound = key => ({flags: {wildpath: {enchantment: {key}}}});
  const items = [
    {id: "sword", type: "gear", name: "Longsword", system: {}, effects: [bound("test-blessing")]},
    {id: "plus", type: "gear", name: "Longsword", system: {}, effects: [bound("weapon-1")]},
    {id: "club", type: "gear", name: "Club", system: {}},
    {...attack("slash", "longsword"), flags: {wildpath: {grantedBy: "sword"}}},
    {...attack("plus-slash", "longsword"), flags: {wildpath: {grantedBy: "plus"}}},
    {...attack("bonk", "club"), flags: {wildpath: {grantedBy: "club"}}},
    attack("dagger", "dagger"),
    attack("flame", "longsword", {tags: ["magical"]})
  ];
  // Magic Weapon on the Dagger: an effect on its creature that makes it a magic weapon. A disabled one on the Club does
  // not count, nor an effect only naming the Club in its rules (2024 Shillelagh).
  const magicWeapon = (id, disabled=false) => ({disabled, flags: {wildpath: {conditionEffect: {definition: {magicWeapon: id}}}},
    system: {ruleElements: [{type: "Modifier", data: {domains: ["attack"]}, predicate: {tagsAny: [`weapon:${id}`]}}]}});
  const effects = [magicWeapon("dagger"), magicWeapon("club", true),
    {system: {ruleElements: [{type: "Modifier", predicate: {tagsAll: ["weapon:club", "might"]}}]}}];
  const options = (optionsFrom, enchant) => actionDefinitionFromItem({type: "action", actor: {items, effects}, system: {definition: {schemaVersion: 1,
    id: "action:bless", label: "Bless", costs: {allOf: []}, targeting: {type: "self"}, ...(enchant ? {enchant} : {}),
    configuration: [{id: "item", type: "select-one", label: "Item", required: true, options: [], optionsFrom}]}}})
    .definition.configuration[0].options.map(option => option.value);
  const enchant = {choiceId: "item", key: "test-blessing", effects: [{name: "Blessing", ruleElements: []}]};
  assert.deepEqual(options({type: "gear", kinds: ["weapon"]}, enchant), ["sword", "plus", "club", "dagger", "flame"], "without the key, any");
  assert.deepEqual(options({type: "gear", kinds: ["weapon"], magical: false}, enchant), ["sword", "club"],
    "its own binding may be picked again; another's, a magic item's and Magic Weapon's may not");
  assert.deepEqual(options({type: "weapons", magical: false}), ["club"], "Magic Weapon's own choice: any binding counts");
  items[0].system.active = false;
  assert.equal(options({type: "weapons"}).at(-1), "sword", "a weapon put away comes after those held");
});

/** The effects an Action's enchantment makes on its creature's Item `itemId`, picked in the "item" choice. */
async function bindOn(itemId, actionDefinition, {choices=[], configuration, items={}, action}={}) {
  const created = [];
  const item = {id: itemId, effects: [], createEmbeddedDocuments: async (type, data) => { created.push(...data); return data; }};
  const actor = {uuid: "Actor.a", system: {details: {level: 5}}, items: {get: id => ({[itemId]: item, ...items})[id] ?? null}};
  await createFoundryEnchantments({game: {user: {id: "gm"}, users: {activeGM: {id: "gm"}}, actors: [], scenes: []}})
    .afterResolution({options: {actor, action}, state: {actionDefinition,
      configuration: {choices: [{id: "item", value: itemId}, ...choices], ...configuration}}});
  return created;
}

test("an enchantment of several options applies the one chosen (Shield, +1, +2, or +3)", async () => {
  const bonus = value => ({name: `Shield +${value}`, ruleElements: [{type: "Modifier", data: {domains: ["defense.ac"], value}}]});
  const created = await bindOn("shield", {id: "action:shield", enchant: {choiceId: "item", optionChoiceId: "enchantment", key: "shield",
    effects: [bonus(1), bonus(2), bonus(3)]}}, {choices: [{id: "enchantment", value: "1"}]});
  assert.deepEqual(created.map(effect => [effect.name, effect.system.ruleElements[0].data.value]), [["Shield +2", 2]]);
});

test("a spell's enchantment keeps the level it was cast at, so Dispel Magic can end it; one that is no spell keeps none", async () => {
  const enchant = async (tags, configuration) => {
    const created = await bindOn("sword", {id: "action:magic-weapon", tags, metadata: {spellLevel: 2}, enchant: {choiceId: "item", key: "magic-weapon",
      effects: [{name: "Magic Weapon", ruleElements: []}]}}, {configuration});
    return created[0].flags.wildpath.enchantment.spellLevel;
  };
  assert.equal(await enchant(["spell"], {castingLevel: 4}), 4, "the slot it was cast with");
  assert.equal(await enchant(["spell"], {}), 2, "else the spell's own level");
  assert.equal(await enchant([], {}), undefined, "an infusion is no spell");
});

test("an enchantment that needs attunement is made unattuned, and gives nothing until attuned (Q43)", async () => {
  const bind = async attunement => {
    const created = await bindOn("sword", {id: "action:luck-blade", enchant: {choiceId: "item", key: "luck-blade", ...attunement,
      effects: [{name: "Luck Blade", ruleElements: []}]}});
    return created[0].flags.wildpath.enchantment;
  };
  assert.equal((await bind({attunement: true})).attunement, "required");
  assert.equal("attunement" in (await bind({})), false, "Weapon +1 needs none");
  // Its Item equipped, with no attunement of its own (a base Longsword): only the binding's attunement decides.
  const binding = (attunement, host={active: true}) => ({parent: {documentName: "Item", system: host},
    flags: {wildpath: {enchantment: {key: "luck-blade", ...(attunement ? {attunement} : {})}}}});
  assert.deepEqual([binding("required"), binding("attuned"), binding(null)].map(itemEffectSuppressed), [true, false, false]);
  assert.equal(itemEffectSuppressed(binding("attuned", {active: false})), true, "unequipped");
  assert.equal(itemEffectSuppressed(binding(null, {active: true, attunement: "required"})), true, "gear needing its own attunement");
});

test("a binding brought by gear that needs attunement counts only while that gear is attuned on its creature (Q43, Armor of Resistance)", async () => {
  const bind = async gearAttunement => {
    const gear = {id: "resistance", system: {attunement: gearAttunement}};
    const created = await bindOn("plate", {id: "action:resistance", enchant: {choiceId: "item", key: "armor-of-resistance",
      effects: [{name: "Fire", ruleElements: []}]}}, {items: {resistance: gear}, action: {flags: {wildpath: {grantedBy: "resistance"}}}});
    return created[0].flags.wildpath.enchantment;
  };
  assert.equal((await bind("attuned")).attunedWith, "resistance");
  assert.equal("attunedWith" in (await bind("")), false, "Armor +1's gear needs none");
  const onPlate = (gear) => ({parent: {documentName: "Item", system: {active: true}, actor: {items: {get: id => ((id === "resistance") ? gear : null)}}},
    flags: {wildpath: {enchantment: {key: "armor-of-resistance", attunedWith: "resistance"}}}});
  assert.equal(itemEffectSuppressed(onPlate({system: {attunement: "attuned"}})), false);
  assert.equal(itemEffectSuppressed(onPlate({system: {attunement: "required"}})), true, "the gear unattuned");
  assert.equal(itemEffectSuppressed(onPlate(null)), true, "the Plate handed to a creature without the gear");
});

test("attunement belongs to a creature: attuned Items and bindings count toward its limit and need attuning again when handed over (Q107)", () => {
  const effect = (id, attunement) => ({id, flags: {wildpath: {enchantment: {key: "luck-blade", attunement}}}});
  const sword = {system: {active: true}, effects: [effect("luck", "attuned"), effect("other", "required")]};
  const ring = {system: {attunement: "attuned"}, effects: []};
  const cloak = {system: {attunement: "required"}, effects: []};
  assert.equal(attunedCount([sword, ring, cloak]), 2);
  assert.deepEqual(unattunedOnArrival(sword), {system: null, effects: [{_id: "luck", "flags.wildpath.enchantment.attunement": "required"}]});
  assert.deepEqual(unattunedOnArrival(ring), {system: {"system.attunement": "required"}, effects: []});
  assert.deepEqual(unattunedOnArrival(cloak), {system: null, effects: []}, "nothing attuned: nothing changes");
});

test("a template's tier is its granting gear's rarity; a blank or unmatched rarity leaves the holder's pick (Q44, Q108)", () => {
  const tiers = {schemaVersion: 1, id: "action:wand", label: "Wand of the War Mage", costs: {allOf: []}, targeting: {type: "self"},
    configuration: [{id: "item", type: "select-one", label: "Item", required: true, options: [], optionsFrom: {type: "gear", kinds: []}},
      {id: "enchantment", type: "option", label: "Wand", required: true, options: ["uncommon", "rare", "veryRare"]
        .map((rarity, index) => ({id: String(index), label: `+${index + 1}`, value: String(index), rarity}))}],
    enchant: {choiceId: "item", optionChoiceId: "enchantment", key: "wand", effects: [1, 2, 3].map(value => ({name: `+${value}`, ruleElements: []}))}};
  const offered = (rarity, grantedBy="wand") => {
    const wand = {id: "wand", type: "gear", name: "Wand", system: {rarity}};
    const items = [wand];
    const action = {id: "template", type: "action", actor: {items}, flags: {wildpath: {grantedBy}}, system: {definition: tiers}};
    items.push(action);
    return actionDefinitionFromItem(action).definition.configuration.find(choice => choice.id === "enchantment").options.map(option => option.value);
  };
  assert.deepEqual(offered("rare"), ["1"], "the GM's Rare: +2 only, its index kept");
  assert.deepEqual(offered(""), ["0", "1", "2"], "no rarity set: the holder picks");
  assert.deepEqual(offered("legendary"), ["0", "1", "2"], "no tier of that rarity");
  assert.deepEqual(offered("rare", null), ["0", "1", "2"], "no gear brought it (Weapon +1, +2 or +3)");
});

test("a binding replaced on its Item is deleted as no ending, so its effect.ended does not run; one past its creator's limit ends", async () => {
  const deleted = [];
  // Foundry's delete and deleteEmbeddedDocuments write into the options they are given (operation.parent), as these do.
  const old = (id, at) => ({id, flags: {wildpath: {enchantment: {key: "vessel", creatorRef: "Actor.a", at}}},
    delete: async (options={}) => { options.parent = "actor"; deleted.push([id, options.wildpath]); }});
  const gem = {id: "gem", effects: [old("on-gem", 2)], createEmbeddedDocuments: async (type, data) => data,
    async deleteEmbeddedDocuments(type, ids, options={}) {
      options.parent = this;
      deleted.push([ids.join(), options.wildpath]);
      this.effects = this.effects.filter(each => !ids.includes(each.id));
    }};
  const pearl = {id: "pearl", effects: [old("on-pearl", 1)]};
  const actor = {uuid: "Actor.a", system: {details: {level: 5}}, items: Object.assign([gem, pearl], {get: id => (id === "gem" ? gem : null)})};
  const game = {user: {id: "gm"}, users: {activeGM: {id: "gm"}}, actors: [actor], scenes: []};
  const state = {actionDefinition: {id: "action:vessel", enchant: {choiceId: "item", key: "vessel", limit: 1,
    effects: [{name: "Vessel", ruleElements: []}]}}, configuration: {choices: [{id: "item", value: "gem"}]}};
  await createFoundryEnchantments({game}).afterResolution({options: {actor}, state});
  assert.deepEqual(deleted.map(([id]) => id), ["on-gem", "on-pearl"], "the same key on its Item, then the oldest past the limit");
  assert.deepEqual(deleted.map(([, flag]) => flag), [{ended: false}, undefined], "the oldest past the limit ends (Infuse Item)");
});

test("dropHeld lets go of a weapon, not armor whose binding gives its holder an attack", async () => {
  globalThis.Actor ??= class {};
  globalThis.foundry ??= {data: {fields: {}, ActiveEffectTypeDataModel: class {}}, documents: {}, utils: {}};
  const {default: WildPathActor} = await import("../module/documents/actor.mjs");
  const list = [
    {id: "sword", type: "gear", system: {active: true}},
    {id: "plate", type: "gear", system: {active: true, armor: "heavy"}},
    {id: "slash", type: "action", flags: {wildpath: {grantedBy: "sword"}}, system: {definition: {attack: {}}}},
    {id: "gauntlet", type: "action", flags: {wildpath: {grantedBy: "plate", grantedByEffect: "infusion"}}, system: {definition: {attack: {}}}}
  ];
  const updates = [];
  const actor = {items: withGet(list),
    updateEmbeddedDocuments: async (type, data) => updates.push(...data.map(entry => entry._id))};
  actor.heldItems = WildPathActor.prototype.heldItems;
  await WildPathActor.prototype.dropHeld.call(actor);
  assert.deepEqual(updates, ["sword"]);
});

test("binding a template's enchantment costs no Action outside combat (Q168), and an Action in one; its other costs stay", t => {
  const elven = srdItem("elven-chain-dmg");
  const actor = {uuid: "Actor.smith", system: {}, items: [], effects: [], statuses: new Set()};
  const costs = (item, combat) => {
    setGlobals(t, {game: {combat, combats: combat ? [combat] : []}});
    return actionDefinitionFromItem({id: "item", name: item.name, type: "action", system: item.system, flags: item.flags, actor}).definition.costs.allOf
      .map(cost => cost.capability);
  };
  const fight = {id: "fight", started: true, round: 1, turn: 0, combatants: [], combatant: null};
  assert.deepEqual([costs(elven, null), costs(elven, fight)], [[], ["action"]]);
  // An Unconscious creature still can't: its Action stays, unpayable.
  setGlobals(t, {game: {combat: null, combats: []}});
  const out = {...actor, system: {resourceCaps: {action: 0}}};
  const read = (definition, holder=actor) => actionDefinitionFromItem({id: "item", name: "Elven", type: "action", system: {definition}, actor: holder});
  assert.equal(read(elven.system.definition, out).definition.costs.allOf.length, 1);
  const {definition: replacing} = read({...elven.system.definition, replacesAttack: true});
  assert.deepEqual(validateActionDefinition(replacing).errors, [], "no Action to replace an attack with");
  const oil = srdItem("oil-of-sharpness-apply-oil-to-weapon");
  assert.deepEqual(costs(oil, null), ["oil-of-sharpness"]);
});

test("looking for a creator's enchantments builds no creature V14 has not built yet that stores no Item of its own", () => {
  const items = [{id: "sword", effects: [{flags: {wildpath: {enchantment: {key: "vessel", creatorRef: "Actor.a", at: 3}}}}]}];
  const plain = {isLazyDelta: true, _source: {delta: {items: []}}, baseActor: {items}, get actor() { throw new Error("built"); }};
  const armed = {isLazyDelta: true, _source: {delta: {items: [{}]}}, baseActor: {items: []}, actor: {items}};
  assert.deepEqual(enchantmentsOf({actors: [], scenes: [{tokens: [plain, armed]}]}, "vessel", "Actor.a").map(({at}) => at), [3]);
});
