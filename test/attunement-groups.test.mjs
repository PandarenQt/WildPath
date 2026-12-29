import {test} from "node:test";
import assert from "node:assert/strict";
import {attunedCount, attunementRefusal, freedItems, unremovable} from "../module/helpers/effect-sources.mjs";
import {evaluateRuleElement} from "../module/helpers/rule-elements.mjs";
import {refuseRemoval} from "../module/helpers/rule-guard.mjs";
import {ruleGaps, ruleIssues, rowsToRules, rulesToRows} from "../module/helpers/rule-builder.mjs";
import {endEffectsOnTargets} from "../module/resolvers/foundry-multiplayer-runtime.mjs";

/* Items that share an attunement slot, exclude each other or have slots of their own, and gear that will not come off. */
const rule = (type, data, more={}) => ({schemaVersion: 1, id: "r", type, data, ...more});
const group = (name, how={}) => rule("AttunementGroup", {group: name, ...how});
const gear = (id, attunement, ...ruleElements) => ({id, name: id, type: "gear", effects: [], system: {active: true, attunement, ruleElements},
  async update(changes) { for ( const [path, value] of Object.entries(changes) ) this.system[path.split(".")[1]] = value; }});
const bearer = (items, slots={}) => {
  const actor = {uuid: "Actor.a", name: "Ana", statuses: new Set(), effects: [], system: {}, items, getStatistic: key => ({totalModifier: slots[key] ?? 0})};
  for ( const item of items ) item.actor = actor;
  return actor;
};
const plain = ids => ids.map(id => gear(id, "attuned"));

test("a group that shares fills one slot, and joining it is free even at the limit", () => {
  const storm = id => gear(id, "attuned", group("storm", {shares: true}));
  const items = [storm("a"), storm("b"), ...plain(["c", "d"])];
  assert.equal(attunedCount(items), 3);
  assert.equal(attunementRefusal(gear("e", "required", group("storm", {shares: true})), bearer(items)), null);
  assert.deepEqual(attunementRefusal(gear("e", "required"), bearer(items)), {key: "AttuneLimit", data: {max: 3}});
  assert.deepEqual(attunementRefusal(gear("e", "required", group("sun", {shares: true})), bearer(items)), {key: "AttuneLimit", data: {max: 3}});
});

test("one of a single group at a time, whichever of the two says so", () => {
  const worn = gear("crown", "attuned", group("regalia", {single: true}));
  assert.deepEqual(attunementRefusal(gear("orb", "required", group("regalia")), bearer([worn])), {key: "AttuneSingle", data: {name: "orb", other: "crown"}});
  assert.equal(attunementRefusal(gear("orb", "required", group("tools", {single: true})), bearer([worn])), null);
  assert.equal(attunementRefusal(gear("orb", "required", group("storm")), bearer([gear("b", "attuned", group("storm"))])), null, "named, not limited");
});

test("a group's own slots hold only its items, and bindings count as items do", () => {
  const gadget = id => gear(id, "attuned", group("gadget")), slots = {"attunement.max.gadget": 1};
  assert.equal(attunementRefusal(gear("g", "required", group("gadget")), bearer(plain(["a", "b", "c"]), slots)), null);
  assert.equal(attunementRefusal(gear("x", "required"), bearer([gadget("g"), ...plain(["a", "b"])], slots)), null);
  assert.equal(attunementRefusal(gear("x", "required"), bearer(plain(["a", "b", "c"]), slots)).key, "AttuneLimit");
  assert.equal(attunementRefusal(gear("h", "required", group("gadget")), bearer([gadget("g"), ...plain(["a", "b", "c"])], slots)).key, "AttuneLimit");
  const sword = gear("sword", "");
  const binding = {id: "b", system: {ruleElements: [group("gadget")]}, flags: {wildpath: {enchantment: {attunement: "required"}}}};
  sword.effects = [binding];
  const actor = bearer([sword, ...plain(["a", "b", "c"])], slots);
  assert.equal(attunementRefusal(sword, actor, binding), null);
});

test("Unremovable gear stays on while its rule applies: for a player, not the GM, and only what takes it off", () => {
  const game = {users: {activeGM: {}}}, player = {isGM: false};
  const told = [], ui = {notifications: {warn: text => told.push(text)}};
  const refused = (item, changes) => refuseRemoval(item, player, {changes, game, ui});
  const helm = gear("helm", "attuned", rule("Unremovable", {tags: ["curse"]}));
  const actor = bearer([helm]);
  assert.deepEqual([refused(helm, {system: {active: false}}), refused(helm, {"system.attunement": "required"}), refused(helm, null), refused(helm, {name: "x"}), refused(helm, {system: {active: true}})],
    [true, true, true, false, false]);
  assert.equal(told.length, 3);
  assert.equal(refuseRemoval(helm, {isGM: true}, {game, ui}), false);
  helm.system.active = false;
  assert.equal(refused(helm, null), true, "attuned, though not worn");
  Object.assign(helm.system, {active: true, attunement: "required"});
  assert.equal(refused(helm, null), false, "not attuned yet");
  helm.system.ruleElements = [rule("Unremovable", {attunement: "any"})];
  assert.equal(refused(helm, null), true, "its rule does not wait");
  helm.system.ruleElements = [rule("Unremovable", {}, {predicate: {hasCondition: "hexed"}})];
  helm.system.attunement = "";
  assert.equal(unremovable(helm).length, 0);
  actor.statuses.add("hexed");
  assert.equal(unremovable(helm).length, 1, "while its condition lasts");
  assert.equal(refused(gear("rope", ""), null), false);
});

test("an Action that ends curses frees the gear a curse holds", async () => {
  const curse = {tags: ["curse"]};
  const items = [gear("helm", "attuned", rule("Unremovable", curse)), gear("boots", "", rule("Unremovable", curse)), gear("ring", "attuned", rule("Unremovable", {})), gear("cloak", "attuned")];
  const actor = Object.assign(bearer(items), {deleteEmbeddedDocuments: async () => {}});
  assert.deepEqual(freedItems(actor, new Set(["curse"])).map(({item, changes}) => [item.id, changes]),
    [["helm", {"system.attunement": "required"}], ["boots", {"system.active": false}]]);
  const token = {id: "a", uuid: "Scene.s.Token.a", name: "A", actor, flags: {}};
  token.parent = {tokens: {get: () => token}};
  const end = ends => endEffectsOnTargets({state: {actionDefinition: {ends}, source: {tokenRef: token.uuid}, targets: [{tokenId: "a"}]}}, {fromUuid: async () => token, game: {scenes: []}});
  await end({tags: ["poison"]});
  assert.equal(items[0].system.attunement, "attuned");
  await end(curse);
  assert.deepEqual(items.map(({system}) => [system.active, system.attunement]), [[true, "required"], [false, ""], [true, "attuned"], [true, "attuned"]]);
});

test("wrong shapes are refused, and the rows write each rule back", () => {
  const ok = (type, data, more) => evaluateRuleElement(rule(type, data, more), {}).ok;
  assert.ok(ok("AttunementGroup", {group: "storm-set", shares: true}) && ok("Unremovable", {}) && ok("Unremovable", {tags: ["curse"], attunement: "any"}));
  for ( const data of [{}, {group: "Storm Set"}, {group: "a", shares: false}, {group: "a", shares: true, single: true}, {group: "a", slots: 1}] ) assert.equal(ok("AttunementGroup", data), false, JSON.stringify(data));
  for ( const data of [{tags: []}, {tags: "curse"}, {until: "dawn"}] ) assert.equal(ok("Unremovable", data), false, JSON.stringify(data));
  assert.equal(ruleIssues([{...group("a"), predicate: {hasCondition: "prone"}}]).length, 1);
  const rules = [group("storm", {shares: true}), rule("Unremovable", {tags: ["curse"]}), rule("Modifier", {domains: ["attunement.max.storm"], value: 1, modifierType: "untyped"})];
  const rows = rulesToRows(rules);
  assert.deepEqual([ruleGaps(rules), ruleIssues(rules), rowsToRules(rows, rules).ruleElements], [[], [], rules]);
  assert.deepEqual(rows.map(row => row.kind), ["attunementGroup", "unremovable", "bonus"]);
  const written = rowsToRules([{...rows[0], attuneGroup: "Sun Set", groupMode: "single"}, {...rows[1], freedBy: ""}, {...rows[2], slotsFor: ""}], rules).ruleElements;
  assert.deepEqual(written.map(({data}) => data), [{group: "sun-set", single: true}, {}, {domains: ["attunement.max"], value: 1, modifierType: "untyped"}]);
  assert.deepEqual(rowsToRules([rows[0], rows[1], {...rows[2], slotsFor: "Sun Set"}], rules).ruleElements[2].data.domains, ["attunement.max.sun-set"]);
});
