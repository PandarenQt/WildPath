import {test} from "node:test";
import assert from "node:assert/strict";
import {buyPrice, coinsInCopper, craftingPlan, craftingPlanOf, isObject, newItemData, spendGold} from "../module/helpers/crafting.mjs";

test("2024 crafting: mundane by price, magic by rarity (half for consumables), a scroll by its spell's level", () => {
  assert.deepEqual(craftingPlan({price: 50}), {days: 5, cost: 25}, "a Longbow");
  assert.deepEqual(craftingPlan({price: 1}), {days: 1, cost: 0.5});
  assert.deepEqual(craftingPlan({price: 400, rarity: "uncommon"}), {days: 10, cost: 200});
  assert.deepEqual(craftingPlan({price: 50, rarity: "common", consumable: true}), {days: 3, cost: 25}, "a Potion of Healing");
  assert.deepEqual(craftingPlan({scrollLevel: 3}), {days: 5, cost: 150});
});

test("an Item's crafting plan reads its system fields, else a converted Item's flags", () => {
  assert.deepEqual(craftingPlanOf({system: {price: 50}}), {days: 5, cost: 25});
  assert.deepEqual(craftingPlanOf({system: {}, flags: {wildpath: {price: 50, rarity: "common", source: {type: "consumable"}}}}),
    {days: 3, cost: 25}, "a converted Potion of Healing");
  assert.deepEqual(craftingPlanOf({system: {price: 1, rarity: "uncommon"}, flags: {wildpath: {price: 9, rarity: "rare"}}}),
    {days: 10, cost: 200}, "the system fields win over the flags");
  assert.deepEqual(craftingPlanOf({flags: {wildpath: {scrollLevel: 3}}}), {days: 5, cost: 150}, "a Spell Scroll");
});

test("spending gold makes change from a character's coins, or refuses when it has too little", () => {
  assert.equal(coinsInCopper({gp: 3, sp: 5, cp: 2, pp: 1, ep: 2}), 1452);
  assert.deepEqual(spendGold({gp: 30}, 25), {pp: 0, gp: 5, sp: 0, cp: 0, ep: 0});
  assert.deepEqual(spendGold({pp: 1}, 0.5), {pp: 0, gp: 9, sp: 5, cp: 0, ep: 0});
  assert.equal(spendGold({gp: 1}, 2), null);
});

test("crafting from an item sheet gives back the coins when its item is refused, and posts no chat card", async t => {
  const saved = {foundry: globalThis.foundry, game: globalThis.game, ui: globalThis.ui, ChatMessage: globalThis.ChatMessage, error: console.error};
  t.after(() => { console.error = saved.error; delete saved.error; Object.assign(globalThis, saved); });
  globalThis.foundry = {applications: {api: {HandlebarsApplicationMixin: base => base, DialogV2: {input: async () => ({actor: "hero"})}},
    sheets: {ItemSheetV2: class {}}}, utils: {escapeHTML: text => text}};
  const {default: WildPathItemSheet} = await import("../module/applications/item-sheet.mjs");
  const craft = WildPathItemSheet.DEFAULT_OPTIONS.actions.craft;
  const item = {name: "Rope", system: {price: 20}, flags: {}, toObject: () => ({_id: "r", name: "Rope", system: {price: 20, quantity: 5}})};
  const world = (create, update) => {
    const actor = {id: "hero", name: "Hero", type: "character", hasPlayerOwner: true, system: {currency: {gp: 30}}, items: [],
      createEmbeddedDocuments: create ?? (async (type, data) => { actor.items.push(...data); return data; })};
    actor.update = update?.(actor) ?? (async data => { actor.system.currency = data["system.currency"]; });
    const cards = [];
    const errors = [];
    globalThis.game = {actors: Object.assign([actor], {get: id => (id === "hero" ? actor : undefined)}),
      i18n: {format: key => key, localize: key => key}};
    globalThis.ui = {notifications: {warn: () => {}, error: message => errors.push(message)}};
    globalThis.ChatMessage = {create: async ({content}) => { cards.push(content); }};
    console.error = () => {};
    return {actor, cards, errors};
  };
  const paid = world();
  await craft.call({item});
  assert.deepEqual([coinsInCopper(paid.actor.system.currency), paid.actor.items[0].system.quantity, paid.cards], [2000, 1, ["WILDPATH.CRAFT.Done"]]);
  // Foundry resolves a creation a _preCreate refuses with none made.
  const refused = world(async () => []);
  await craft.call({item});
  assert.deepEqual([refused.actor.system.currency, refused.cards, refused.errors], [{gp: 30}, [], ["WILDPATH.CRAFT.Failed"]]);
  // Neither the item nor the refund lands: the GM is told to check its coins.
  const stuck = world(async () => { throw new Error("no item"); },
    actor => async data => { if ( data["system.currency"].gp === 30 ) throw new Error("no refund"); actor.system.currency = data["system.currency"]; });
  await craft.call({item});
  assert.deepEqual([stuck.cards, stuck.errors], [[], ["WILDPATH.CRAFT.FailedUndo"]]);
});

test("buying costs the price, else what the rarity or scroll level does; an artifact or a priceless item is not for sale", () => {
  assert.equal(buyPrice({system: {price: 1}, flags: {}}), 1, "a Rope");
  assert.equal(buyPrice({system: {}, flags: {wildpath: {price: 50, rarity: "common"}}}), 50, "a price outranks the rarity");
  assert.equal(buyPrice({system: {price: 0, rarity: "rare"}}), 4000);
  assert.equal(buyPrice({system: {price: 0, rarity: "common"}, flags: {wildpath: {source: {type: "consumable"}}}}), 50);
  assert.equal(buyPrice({system: {price: 0, rarity: "artifact"}}), 0);
  assert.equal(buyPrice({system: {price: 0, rarity: ""}}), 0);
});

test("an object is gear or an Action with a price, not one its gear brought", () => {
  assert.equal(isObject({type: "gear"}), true);
  assert.equal(isObject({type: "action", flags: {wildpath: {price: 15}}}), true);
  assert.equal(isObject({type: "action", flags: {wildpath: {price: 4000, grantedBy: "wand"}}}), false);
  assert.equal(isObject({type: "action", flags: {}}), false);
});

test("a new copy of a compendium's item names it, so its granted Actions are found", t => {
  const {game} = globalThis;
  t.after(() => { globalThis.game = game; });
  globalThis.game = {items: {fromCompendium: item => ({...item.toObject(), _stats: {compendiumSource: item.uuid}})}};
  const wand = {uuid: "Compendium.wand", inCompendium: true, toObject: () => ({_id: "w", system: {quantity: 3}})};
  assert.deepEqual(newItemData(wand), {_stats: {compendiumSource: "Compendium.wand"}, system: {quantity: 1}});
});

test("buying from an item sheet spends the price and gives one, a bundle for ammunition; too few coins or no price changes nothing", async t => {
  const saved = {foundry: globalThis.foundry, game: globalThis.game, ui: globalThis.ui, ChatMessage: globalThis.ChatMessage};
  t.after(() => void Object.assign(globalThis, saved));
  globalThis.foundry = {applications: {api: {HandlebarsApplicationMixin: base => base, DialogV2: {input: async () => ({actor: "hero"})}},
    sheets: {ItemSheetV2: class {}}}, utils: {escapeHTML: text => text}};
  const {default: WildPathItemSheet} = await import("../module/applications/item-sheet.mjs");
  const said = [];
  const actor = {id: "hero", name: "Hero", type: "character", hasPlayerOwner: true, system: {currency: {gp: 3}}, items: [],
    createEmbeddedDocuments: async (type, data) => { actor.items.push(...data); return data; },
    update: async data => { actor.system.currency = data["system.currency"]; }};
  globalThis.game = {actors: Object.assign([actor], {get: () => actor}), i18n: {format: key => key, localize: key => key}};
  globalThis.ui = {notifications: {warn: message => void said.push(message), error: message => void said.push(message)}};
  globalThis.ChatMessage = {create: async ({content}) => void said.push(content)};
  const buy = (name, system, flags={}) => WildPathItemSheet.DEFAULT_OPTIONS.actions.buy.call({item: {name, system, flags,
    toObject: () => ({_id: "i", name, system})}});
  await buy("Rope", {price: 1, quantity: 5});
  await buy("Arrows", {price: 1, quantity: 20}, {wildpath: {source: {subtype: "arrow"}}});
  assert.deepEqual(actor.items.map(item => [item.name, item.system.quantity]), [["Rope", 1], ["Arrows", 20]]);
  assert.equal(coinsInCopper(actor.system.currency), 100);
  await buy("Lantern", {price: 5, quantity: 1});
  await buy("Relic", {price: 0, rarity: "artifact", quantity: 1});
  assert.equal(coinsInCopper(actor.system.currency), 100);
  assert.equal(actor.items.length, 2);
  assert.deepEqual(said, ["WILDPATH.BUY.Done", "WILDPATH.BUY.Done", "WILDPATH.BUY.TooPoor", "WILDPATH.BUY.NoPrice"]);
});
