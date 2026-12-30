import test from "node:test";
import assert from "node:assert/strict";
import {validateActionDefinition, actionDefinitionFromItem} from "../module/helpers/action-definitions.mjs";
import {resolveActionConfiguration} from "../module/helpers/action-configuration.mjs";
import {createFoundryTemporaryItems} from "../module/adapters/foundry-v14-temporary-items.mjs";
import {grantChosenItems, grantItemsFor} from "../module/resolvers/foundry-multiplayer-runtime.mjs";
import {loadSpellCatalog, wantsSpellCatalog} from "../module/helpers/spell-catalog.mjs";
import {builderGaps, builderToDefinition, definitionToBuilder} from "../module/helpers/action-builder.mjs";

const action = extra => ({schemaVersion: 1, id: "make-things", label: "Make Things", tags: [], costs: {allOf: [{capability: "action", amount: 1}]}, ...extra});
const HOUR = 3600;

/** A world with a maker and a friend, and three things to give: gear, a weapon that is an Action, and a spell. */
function world() {
  let next = 0;
  const actorOf = uuid => ({uuid, id: uuid, name: uuid, system: {}, items: [],
    async createEmbeddedDocuments(type, data) {
      const made = data.map(entry => ({...entry, id: `made${++next}`}));
      this.items.push(...made);
      return made;
    },
    async deleteEmbeddedDocuments(type, ids) { this.items = this.items.filter(item => !ids.includes(item.id)); }});
  const [maker, friend] = [actorOf("Actor.maker"), actorOf("Actor.friend")];
  const feature = {id: "feature", name: "Maker", system: {ruleElements: [{data: {action: {id: "make-things"}}}]}, flags: {}};
  maker.items.push(feature);
  const sources = {berry: {name: "Test Berry", type: "gear", system: {quantity: 5}},
    stick: {name: "Test Stick", type: "action", system: {definition: {attack: {weapon: {category: "simple"}}}}},
    beast: {documentName: "Actor", name: "Test Beast", type: "npc", system: {}},
    spark: {name: "Test Spark", type: "action", system: {definition: {tags: ["spell"]}}}};
  const loose = [];
  const game = {user: {id: "gm"}, users: {activeGM: {id: "gm"}}, time: {worldTime: 1000}, actors: [maker, friend], scenes: [], items: loose};
  const fromUuid = async uuid => (sources[uuid] ? {documentName: "Item", ...sources[uuid], toObject: () => structuredClone(sources[uuid])} : null);
  const use = async (grantItems, {choices={}, ...extra}={}) => {
    const definition = action({grantItems, ...extra});
    assert.deepEqual(validateActionDefinition(definition).errors ?? [], []);
    return grantChosenItems({options: {actor: maker}, state: {actionDefinition: definition, configuration: {choices}}}, {fromUuid, game});
  };
  const names = actor => actor.items.filter(item => item !== feature).map(item => item.name);
  return {maker, friend, game, loose, use, names, temporary: createFoundryTemporaryItems({game, fromUuidSync: uuid => [maker, friend].find(actor => actor.uuid === uuid) ?? null})};
}

/** Hands an Item over as the sheets do: its data, flags included, made anew on the other creature. */
async function handOver(from, to, name) {
  const item = from.items.find(entry => entry.name === name);
  await to.createEmbeddedDocuments("Item", [structuredClone(item)]);
  await from.deleteEmbeddedDocuments("Item", [item.id]);
}

test("a grant gives a number of Items that end after a time, whoever has them by then", async () => {
  const {maker, friend, game, loose, use, names, temporary} = world();
  await use({items: ["berry", "stick", "spark"], quantity: 3, lasts: {value: 1, units: "hours"}});
  assert.deepEqual(names(maker), ["Test Berry", "Test Stick", "Test Stick", "Test Stick", "Test Spark"], "gear is one stack, a weapon three, a spell once");
  const [berry, stick, , , spark] = maker.items.slice(1);
  assert.equal(berry.system.quantity, 3);
  assert.deepEqual([berry, stick, spark].map(item => item.flags.wildpath.grantedBy), [undefined, undefined, "feature"], "an object can be handed over; a spell goes with its feature");
  assert.equal(berry.flags.wildpath.temporary.expires, 1000 + HOUR);
  await handOver(maker, friend, "Test Berry");
  loose.push({id: "loose", name: "Test Stick", flags: structuredClone(stick.flags), async delete() { loose.length = 0; }});
  await temporary.onWorldTime(999 + HOUR);
  assert.deepEqual([names(friend), loose.length], [["Test Berry"], 1], "not before its time");
  await temporary.onRest(maker, "longRest");
  assert.deepEqual(names(friend), ["Test Berry"], "a rest ends none that lasts a time");
  game.users.activeGM = {id: "another"};
  await temporary.onWorldTime(1000 + HOUR);
  assert.deepEqual(names(friend), ["Test Berry"], "only the active GM ends them");
  game.users.activeGM = {id: "gm"};
  await temporary.onWorldTime(1000 + HOUR);
  assert.deepEqual([names(maker), names(friend), loose.length], [[], [], 0]);
});

test("what is no Item is not given, and two time changes at once delete an Item once", async () => {
  const {maker, use, names, temporary} = world();
  await use({items: ["beast", "berry"], lasts: {value: 1, units: "minutes"}});
  assert.deepEqual(names(maker), ["Test Berry"], "a creature's uuid gives nothing");
  const deleted = [], remove = maker.deleteEmbeddedDocuments;
  maker.deleteEmbeddedDocuments = async function(type, ids) {
    deleted.push(...ids);
    await new Promise(done => setTimeout(done, 5));
    return remove.call(this, type, ids);
  };
  await Promise.all([temporary.onWorldTime(2000), temporary.onWorldTime(2006)]);
  assert.equal(deleted.length, 1);
});

test("a grant that lasts until a rest ends with its maker's; a newer batch ends the earlier one", async () => {
  const {maker, friend, use, names, temporary} = world();
  await use({items: ["berry"], lasts: {until: "longRest"}});
  assert.equal(maker.items[1].system.quantity, 5, "as many as the Item has");
  await handOver(maker, friend, "Test Berry");
  await temporary.onRest(friend, "longRest");
  await temporary.onRest(maker, "shortRest");
  assert.deepEqual(names(friend), ["Test Berry"], "neither its holder's rest nor a shorter one");
  await temporary.onRest(maker, "longRest");
  assert.deepEqual(names(friend), []);
  await use({items: ["berry"], lasts: {until: "shortRest"}});
  await temporary.onRest(maker, "longRest");
  assert.deepEqual(names(maker), [], "a Long Rest is a Short Rest too");
  await use({items: ["berry"], replaces: true});
  await handOver(maker, friend, "Test Berry");
  await use({items: ["stick"], replaces: true});
  assert.deepEqual([names(maker), names(friend)], [["Test Stick"], []]);
  // Items with no end are its creature's for good.
  await use({items: ["berry"], quantity: 2});
  assert.equal(maker.items.find(item => item.name === "Test Berry").flags.wildpath.temporary, undefined);
  // Declined, it gives none.
  assert.equal(await grantChosenItems({options: {actor: maker}, state: {actionDefinition: action({grantItems: {items: ["berry"]}}),
    configuration: {trace: [{status: "decline", data: {declined: true}}]}}}, {}), null);
});

test("a choice offers the compendiums' spells by list, school and level", async () => {
  const entry = (id, spellLevel, lists, school) => ({uuid: `Compendium.test.spells.Item.${id}`, name: id, type: "action",
    system: {definition: {metadata: {spellLevel, spellLists: lists}, tags: ["spell", `school:${school}`]}}, flags: {wildpath: {source: {id, type: "spell"}}}});
  const entries = [entry("Alpha", 1, ["wizard"], "evocation"), entry("Beta", 2, ["cleric"], "evocation"), entry("Gamma", 1, ["wizard"], "illusion"), entry("Delta", 0, ["wizard"], "evocation")];
  // A wand's Alpha, which names what casts it, and a feature with a spell level: neither is a spell to pick.
  const wand = {...entry("AlphaWand", 1, undefined, "evocation"), name: "Wand: Alpha", flags: {wildpath: {source: {id: "Alpha", type: "spell", castBy: "Wand"}}}};
  const feature = {...entry("Smite", 1, undefined, "evocation"), flags: {wildpath: {source: {id: "Smite", type: "feat"}}}};
  await loadSpellCatalog({packs: [{documentName: "Item", metadata: {packageName: "test"}, getIndex: async () => [...entries, wand, feature]}], settings: {get: () => true}});
  const offered = (optionsFrom, items=[]) => {
    const definition = action({configuration: [{id: "spell", type: "select-one", label: "Spell", required: true, options: [], optionsFrom: {type: "compendiumSpells", ...optionsFrom}}],
      grantItems: {choiceId: "spell", lasts: {until: "longRest"}}});
    assert.equal(wantsSpellCatalog({definition}), true);
    const item = {id: "maker", type: "action", name: "Maker", system: {definition}};
    item.actor = {id: "a", system: {}, items: [item, ...items]};
    return actionDefinitionFromItem(item, {actor: item.actor}).definition;
  };
  const labels = (...given) => offered(...given).configuration[0].options.map(option => option.label);
  assert.deepEqual(labels({}), ["Delta", "Alpha", "Gamma", "Beta"], "every spell, by level");
  assert.deepEqual(offered({}).configuration[0].options[1].value, entries[0].uuid, "the spell alone, not the wand's too");
  assert.deepEqual(labels({lists: ["wizard"], school: "evocation"}), ["Delta", "Alpha"]);
  assert.deepEqual([labels({level: 0}), labels({minLevel: 1, maxLevel: 1}), labels({minLevel: 2})], [["Delta"], ["Alpha", "Gamma"], ["Beta"]]);
  assert.deepEqual(labels({level: 1}, [{_stats: {compendiumSource: entries[0].uuid}}, {_stats: {compendiumSource: entries[2].uuid}, flags: {wildpath: {temporary: {}}}}]),
    ["Gamma"], "not one it has, save one it has for a while");
  // The picked spell is given; one the choice does not offer is not.
  const {maker, game, names} = world();
  const definition = offered({level: 1});
  maker.items[0].system.ruleElements[0].data.action.id = definition.id;
  const pick = async value => grantChosenItems({options: {actor: maker}, state: {actionDefinition: definition,
    configuration: resolveActionConfiguration({definition, choices: {spell: value}}).configuration ?? {choices: {spell: value}}}},
  {game, fromUuid: async uuid => ({documentName: "Item", toObject: () => structuredClone(entries.find(each => each.uuid === uuid))})});
  await pick(entries[1].uuid);
  assert.deepEqual(names(maker), []);
  await pick(entries[0].uuid);
  assert.deepEqual([names(maker), maker.items[1].flags.wildpath.temporary.until], [["Alpha"], "longRest"]);
});

test("a grant's shapes are checked, and the old one is as it was", async () => {
  const ok = (grantItems, configuration) => validateActionDefinition(action({grantItems, ...(configuration ? {configuration} : {})})).ok;
  assert.equal(ok({choiceId: "land", options: {}}), true);
  for ( const wrong of [{}, {choiceId: "land"}, {items: []}, {items: ["a"], choiceId: "land", options: {}}, {items: ["a"], quantity: 0}, {items: ["a"], quantity: {type: "nothing"}},
    {items: ["a"], lasts: {until: "dawn"}}, {items: ["a"], lasts: {value: 0, units: "hours"}}, {items: ["a"], lasts: {value: 1, units: "moons"}}, {items: ["a"], replaces: "yes"}] ) {
    assert.equal(ok(wrong), false, JSON.stringify(wrong));
  }
  const choice = optionsFrom => [{id: "spell", type: "select-one", label: "Spell", options: [], optionsFrom: {type: "compendiumSpells", ...optionsFrom}}];
  assert.equal(ok({choiceId: "spell"}, choice({})), true);
  for ( const wrong of [{lists: "wizard"}, {level: 10}, {level: 1, minLevel: 1}, {minLevel: 3, maxLevel: 2}, {school: 4}] ) assert.equal(ok({choiceId: "spell"}, choice(wrong)), false, JSON.stringify(wrong));
  // The rows a choice gives by class level carry no end.
  const {maker, game} = world();
  await grantItemsFor(maker, {id: "feature"}, {choiceId: "land", options: {a: {1: ["berry"]}}}, "a", {fromUuid: async uuid => ({uuid, name: "Test Berry"}),
    game: {...game, items: {fromCompendium: document => ({...document, flags: {}})}}});
  assert.deepEqual(maker.items[1].flags.wildpath, {grantedBy: "feature"});
});

test("the Builder writes the Items an Action gives, and leaves a choice's to Advanced", () => {
  const stored = action({});
  const built = (definition, grants) => builderToDefinition({grants}, definition);
  const made = built(stored, {items: ["Item.a", "Item.b"], quantity: "1d4", lasts: "time", value: "8", units: "hours", replaces: true});
  assert.deepEqual(made.errors, []);
  assert.deepEqual(made.definition.grantItems, {items: ["Item.a", "Item.b"], quantity: made.definition.grantItems.quantity, lasts: {value: 8, units: "hours"}, replaces: true});
  assert.equal(made.definition.grantItems.quantity.type, "dice");
  assert.deepEqual([validateActionDefinition(made.definition).ok, builderGaps(made.definition)], [true, []]);
  assert.deepEqual(built(made.definition, {quantity: "2", lasts: "longRest", replaces: false}).definition.grantItems, {items: ["Item.a", "Item.b"], quantity: 2, lasts: {until: "longRest"}});
  assert.equal(built(made.definition, {items: []}).definition.grantItems, null);
  assert.equal(built(made.definition, {quantity: "1d"}).errors[0].field, "grants.quantity");
  const chosen = action({grantItems: {choiceId: "land", options: {}}});
  assert.equal(definitionToBuilder(chosen).grantsReadOnly, true);
  assert.equal(builderGaps(chosen).length > 0, true);
  assert.equal(built(chosen, {items: ["Item.a"]}).definition.grantItems.choiceId, "land");
});
