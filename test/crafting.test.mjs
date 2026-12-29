import {test} from "node:test";
import assert from "node:assert/strict";
import {buyPrice, coinsInCopper, craftingPlan, craftingPlanOf, isObject, newItemData, otherForms, spendGold, splitCoins} from "../module/helpers/crafting.mjs";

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

test("paying takes coins the character has, breaks one only for what they can't pay, and leaves the others", () => {
  const purse = {pp: 2, gp: 3, ep: 4, sp: 25, cp: 130};
  assert.deepEqual(spendGold(purse, 0), purse);
  assert.deepEqual(spendGold(purse, 2), {...purse, gp: 1}, "small coins and electrum are not turned into larger ones");
  assert.deepEqual(spendGold({sp: 200, cp: 50}, 5), {pp: 0, gp: 0, ep: 0, sp: 150, cp: 50});
  assert.deepEqual(spendGold({pp: 1, gp: 1, sp: 3}, 0.4), {pp: 1, gp: 0, ep: 0, sp: 9, cp: 0}, "the smallest coin that covers it is broken");
  const worth = coinsInCopper(purse);
  for ( let copper = 0; copper <= worth; copper += 7 ) {
    const left = spendGold(purse, copper / 100);
    assert.equal(coinsInCopper(left), worth - copper, `${copper} copper: exact`);
    assert.ok(Object.values(left).every(count => Number.isInteger(count) && (count >= 0)), `${copper} copper: no coin below zero`);
  }
  assert.equal(spendGold(purse, (worth + 1) / 100), null);
});

test("coins split evenly, what is over carried down as smaller coins, and only copper is left", () => {
  assert.deepEqual(splitCoins({gp: 340, sp: 75}, 4), {share: {pp: 0, gp: 85, ep: 0, sp: 18, cp: 7}, left: 2});
  assert.deepEqual(splitCoins({pp: 1, ep: 1}, 3), {share: {pp: 0, gp: 3, ep: 0, sp: 5, cp: 0}, left: 0}, "1 PP is 3 GP each and 10 SP over; with 5 SP of electrum, 5 SP each");
  assert.deepEqual(splitCoins({pp: 2, gp: 3, ep: 4, sp: 5, cp: 6}, 1), {share: {pp: 2, gp: 3, ep: 4, sp: 5, cp: 6}, left: 0}, "one character: as found");
  assert.deepEqual(splitCoins({cp: 3, gp: -5, sp: null}, 4), {share: {pp: 0, gp: 0, ep: 0, sp: 0, cp: 0}, left: 3});
  for ( const count of [1, 2, 3, 5, 6, 7] ) {
    const found = {pp: 13, gp: 341, ep: 7, sp: 75, cp: 9};
    const {share, left} = splitCoins(found, count);
    assert.equal((coinsInCopper(share) * count) + left, coinsInCopper(found), `${count}: no coin made or lost`);
    assert.ok(left < count);
  }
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
    globalThis.ChatMessage = {getSpeaker: () => ({}), create: async ({content}) => { cards.push(content); }};
    console.error = () => {};
    return {actor, cards, errors};
  };
  const paid = world();
  await craft.call({item});
  assert.deepEqual([coinsInCopper(paid.actor.system.currency), paid.actor.items[0].system.quantity, paid.cards], [2000, 1, ["WILDPATH.CRAFT.Done"]]);
  const quick = world();
  globalThis.game.i18n.format = (key, {days}) => `${key} ${days}`;
  await craft.call({item: {...item, system: {price: 1}}});
  assert.deepEqual(quick.cards, ["WILDPATH.CRAFT.Done 1 day"]);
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

test("an object is gear, or an Action with a price or a weapon category, not one its gear or an effect brought", () => {
  assert.equal(isObject({type: "gear"}), true);
  assert.equal(isObject({type: "action", flags: {wildpath: {price: 15}}}), true);
  assert.equal(isObject({type: "action", flags: {wildpath: {price: 4000, grantedBy: "wand"}}}), false);
  assert.equal(isObject({type: "action", flags: {}}), false);
  const club = {type: "action", system: {definition: {attack: {type: "melee", weapon: {category: "simple", base: "club"}}}}};
  assert.equal(isObject(club), true, "a weapon made by hand");
  assert.equal(isObject({...club, flags: {wildpath: {grantedByEffect: "blade"}}}), false, "a weapon an effect gives for a while");
  assert.equal(isObject({type: "action", system: {definition: {attack: {type: "melee", statistic: "weapon"}}}}), false, "a Bite");
});

/** The names of what goes with the `dragged` of a holder's Items, each `[name, source, {pool, from, price}]`. */
function formsOf(dragged, rows) {
  const holder = {};
  holder.items = rows.map(([name, source, {pool=null, from=`pack.${name}`, price=50}={}], index) => ({id: `i${index}`, name, type: "action",
    actor: holder, parent: holder, _stats: {compendiumSource: from}, flags: {wildpath: {price, source}},
    system: {ruleElements: pool ? [{id: `${pool}-uses`, type: "GrantResource", data: {resourceId: pool}}] : []}}));
  return otherForms(holder.items[dragged]).map(item => item.name).sort();
}

test("an object's spells go with it whichever Item is dragged: they share its pool or are cast by it", () => {
  const spell = (id, castBy) => ({id, type: "spell", castBy});
  const staff = [["Staff (attack)", {id: "staff", type: "weapon"}, {pool: "staff"}], ["Staff (Two-Handed)", {id: "staff", type: "weapon"}, {pool: "staff"}],
    ["Staff: Cure Wounds", spell("cure", "Staff"), {pool: "staff"}], ["Staff: Restoration", spell("restore", "Staff"), {pool: "staff"}]];
  const others = [["Cure Wounds", {id: "cure", type: "spell"}, {price: NaN}], ["Rod: Cure Wounds", spell("cure", "Rod"), {pool: "rod"}],
    ["Ward", {id: "ward", type: "feat"}, {pool: "staff", price: NaN}]];
  for ( const index of staff.keys() ) {
    assert.deepEqual(formsOf(index, [...staff, ...others]), staff.map(([name]) => name).filter((_, at) => at !== index).sort());
  }
  // A follow-up has no pool: its cast's `castBy` links it, and the cast's pool the object's own Action.
  const candle = [["Candle (Light)", {id: "candle", type: "consumable"}, {pool: "candle"}], ["Candle: Gate", spell("gate", "Candle"), {pool: "candle"}],
    ["Candle: Gate (Small)", spell("gate", "Candle")]];
  assert.deepEqual(formsOf(0, candle), ["Candle: Gate", "Candle: Gate (Small)"]);
  assert.deepEqual(formsOf(2, candle), ["Candle (Light)", "Candle: Gate"]);
});

test("a second object of the same name or compendium Item stays, wherever each came from", () => {
  const potion = {id: "potion", type: "consumable"};
  const rows = [["Potion", potion, {pool: "potion", from: "srd.potion"}], ["Potion", potion, {pool: "potion", from: null}],
    ["Potion", {id: "older", type: "consumable"}, {pool: "potion", from: "book.potion"}], ["Red Potion", potion, {pool: "potion", from: "srd.potion"}]];
  assert.deepEqual(formsOf(0, rows), []);
  assert.deepEqual(formsOf(1, rows.slice(0, 3)), []);
  assert.deepEqual(formsOf(2, rows.slice(0, 3)), []);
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
  globalThis.ChatMessage = {getSpeaker: () => ({}), create: async ({content}) => void said.push(content)};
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
  // A Javelin is two Items in its compendium: one price buys both attacks, and neither is kept when one is refused.
  const pair = ["Javelin", "Javelin (Thrown)"].map((name, index) => ({_id: `j${index}`, id: `j${index}`, name, inCompendium: true, pack: "srd",
    system: {}, flags: {wildpath: {price: 0.5, source: {id: "javelin", type: "weapon"}}}, toObject: () => ({_id: `j${index}`, name, system: {}})}));
  Object.assign(globalThis.game, {items: {fromCompendium: item => item.toObject()},
    packs: {get: () => ({getIndex: async () => pair, getDocument: async id => pair.find(({_id}) => _id === id)})}});
  const buyJavelin = () => WildPathItemSheet.DEFAULT_OPTIONS.actions.buy.call({item: pair[1]});
  await buyJavelin();
  assert.deepEqual([actor.items.slice(2).map(item => item.name), coinsInCopper(actor.system.currency)], [["Javelin (Thrown)", "Javelin"], 50]);
  const removed = [];
  actor.createEmbeddedDocuments = async () => [{id: "half"}];
  actor.deleteEmbeddedDocuments = async (type, ids) => void removed.push(...ids);
  const {error} = console;
  console.error = () => {};
  await buyJavelin();
  console.error = error;
  assert.deepEqual([removed, coinsInCopper(actor.system.currency), said.pop()], [["half"], 50, "WILDPATH.BUY.Failed"]);
  // In a locked compendium, where a GM shops, Foundry disables every control of the sheet: these stay usable.
  const controls = ["craft", "buy", "makeScroll", "delete"].map(action => ({action, disabled: false}));
  Object.getPrototypeOf(WildPathItemSheet.prototype)._toggleDisabled = disabled => { for ( const control of controls ) control.disabled = disabled; };
  WildPathItemSheet.prototype._toggleDisabled.call({element: {querySelectorAll: selector => controls.filter(({action}) => selector.includes(action))}}, true);
  assert.deepEqual(controls.map(({disabled}) => disabled), [false, false, false, true]);
});
