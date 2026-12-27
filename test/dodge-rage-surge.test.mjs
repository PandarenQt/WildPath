import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";

// Only the globals needed to import the real Actor class; no Foundry schema emulation.
globalThis.Actor = class {};
globalThis.foundry = {
  data: {fields: {}, ActiveEffectTypeDataModel: class {}},
  utils: {isEmpty: value => Object.keys(value).length === 0}
};
Math.clamp = (value, min, max) => Math.min(Math.max(value, min), max);
const {default: WildPathActor} = await import("../module/documents/actor.mjs");
const {commonAction} = await import("../module/helpers/common-actions.mjs");
const {actionCombatStatistics} = await import("../module/helpers/combat-statistics.mjs");
const {convertItem, effectRules, exceptsMagicAction} = await import("../scripts/content/dnd5e-to-wildpath.mjs");
const {assertReads} = await import("./fixtures/converter-reads.mjs");

const pack = file => JSON.parse(readFileSync(new URL(`../packs/_source/srd-items/${file}.json`, import.meta.url), "utf8"));
const held = ({name, ruleElements}) => ({name, disabled: false, isSuppressed: false, system: {ruleElements}});
const creature = ({effects=[], statuses=[], flags={}}={}) => {
  const actor = Object.assign(Object.create(WildPathActor.prototype), {id: "hero", uuid: "Actor.hero", name: "Ana", items: [],
    effects: effects.map(held), statuses: new Set(statuses), flags: {wildpath: flags},
    system: {abilities: {might: {value: 18}}, classes: [{id: "barbarian", name: "Barbarian", level: 5}]}});
  actor.allApplicableEffects = () => actor.effects;
  return actor;
};

test("Dodge gives nothing while its creature is held or helpless, nor against an attacker it can't see", () => {
  const dodge = commonAction(null, "dodge").system.definition.effects[0];
  const modes = (statuses, attack) => ["attacked", "save.agility"].map(domain => creature({effects: [dodge], statuses})
    .getRollModes([domain], {context: {attack}}).filter(mode => mode.id.startsWith("dodge")).map(mode => mode.mode).join());
  const both = ["disadvantage", "advantage"];
  assert.deepEqual(modes([], {seenByTarget: true}), both);
  assert.deepEqual(modes([], {}), both, "no sight known: as seen");
  assert.deepEqual(modes([], {seenByTarget: false}), ["", "advantage"], "an unseen attacker; its saves keep theirs");
  assert.deepEqual(modes(["prone", "blinded"], {}), both);
  for ( const status of ["incapacitated", "stunned", "paralyzed", "petrified", "unconscious", "grappled", "restrained"] ) {
    assert.deepEqual(modes([status], {seenByTarget: true}), ["", ""], status);
  }
});

test("Rage's damage is on every Strength weapon attack, thrown too; the 2014 text keeps it to melee", () => {
  const rage = pack("rage-phbbrbRage000000").system.definition.effects.find(effect => JSON.stringify(effect.ruleElements ?? []).includes("damage.weapon"));
  const damage = (file, effects) => actionCombatStatistics(creature({effects}), pack(file).system.definition).damage.modifierTotal;
  for ( const file of ["handaxe-phbwepHandaxe000", "handaxe-thrown-lr187a1dsqbqi000", "javelin-thrown-19opwmmvdqexy000"] ) {
    assert.deepEqual([damage(file, []), damage(file, [rage])], [4, 6], file);
  }
  const predicate = text => effectRules({name: "Rage", changes: [{key: "system.bonuses.mwak.damage", mode: 2, value: "2"}]}, [], {text})[0].predicate;
  assert.deepEqual(predicate("When you make an attack using Strength and deal damage"), {tagsAll: ["might"]});
  assert.deepEqual(predicate("When you make a melee weapon attack using Strength, you gain a bonus to the damage roll"), {tagsAll: ["melee", "might"]});
});

test("Action Surge: one spell cast with an Action a turn, whatever else its extra Action does", t => {
  globalThis.game = {combat: {id: "c", started: true, round: 1, turn: 0}};
  t.after(() => { delete globalThis.game; });
  const [surge] = pack("action-surge-7i7o0v1dci9zx000").system.definition.effects;
  const pay = capability => ({allOf: [{capability, amount: 1}]});
  const spell = capability => ({id: "action:spell", tags: ["spell"], costs: pay(capability)});
  const strike = {id: "action:strike", tags: [], attack: {type: "melee"}, costs: pay("action")};
  const barred = (actor, action) => actor.forbiddingRule(action)?.name ?? null;
  const before = creature({effects: [surge]});
  const after = creature({effects: [surge], flags: {magicTurn: "c:1:0"}});
  assert.equal(barred(before, spell("action")), null, "the turn's first spell");
  assert.equal(barred(after, spell("action")), "Action Surge", "the second");
  assert.deepEqual([barred(after, strike), barred(after, spell("bonus-action"))], [null, null], "an attack, a Bonus Action spell");
  assert.equal(barred(creature({effects: [surge], flags: {magicTurn: "c:0:0"}}), spell("action")), null, "a spell of an earlier turn");
  assert.equal(barred(creature({flags: {magicTurn: "c:1:0"}}), spell("action")), null, "without the surge, only its Action limits it");
  assert.ok(surge.ruleElements.some(rule => rule.data.domains?.includes("resources.action.max")), "still an Action, so Extra Attack starts from it");
});

test("exceptsMagicAction: only the 2024 Action Surge bars the Magic action", () => {
  assertReads(exceptsMagicAction, {none: false,
    reads: [{text: "On your turn, you can take one additional action, except the Magic action.", expected: true}],
    misses: [{name: "2014", text: "On your turn, you can take one additional action."}]});
  const surge = text => convertItem({_id: "testActionSurge1", name: "Action Surge", type: "feat", img: "icons/svg/aura.svg", effects: [],
    system: {source: {license: "CC-BY-4.0", rules: "2024"}, identifier: "action-surge", type: {value: "class"}, description: {value: `<p>${text}</p>`},
      uses: {max: "1", recovery: [{period: "sr", type: "recoverAll"}]}, activities: {}}}).items.find(item => item.type === "action")
    .system.definition.effects[0].ruleElements.map(rule => rule.type);
  assert.deepEqual(surge("You can take one additional action."), ["Modifier"]);
  assert.deepEqual(surge("You can take one additional action, except the Magic action."), ["Modifier", "Forbid"]);
});
