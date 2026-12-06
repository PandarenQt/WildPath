import {test} from "node:test";
import assert from "node:assert/strict";
import {convertItem, focusSpellBonus} from "../scripts/content/dnd5e-to-wildpath.mjs";
import {assertReads} from "./fixtures/converter-reads.mjs";
import {withCastOptions} from "../module/helpers/cast-options.mjs";
import {resolveActionConfiguration} from "../module/helpers/action-configuration.mjs";
import {actionCombatStatistics} from "../module/helpers/combat-statistics.mjs";

// Only the globals needed to import the real Actor class (attack-statistics.test.mjs's).
globalThis.Actor ??= class {};
globalThis.foundry ??= {data: {fields: {}, ActiveEffectTypeDataModel: class {}}, utils: {isEmpty: value => Object.keys(value).length === 0}};
Math.clamp ??= (value, min, max) => Math.min(Math.max(value, min), max);
const {default: WildPathActor} = await import("../module/documents/actor.mjs");

// Gap cluster p-focus-tag (Tasha's Alchemical Savant): a bonus to a spell cast through a chosen focus. The focus is a
// cast option tagging the use `focus:<tool>`, offered while its creature holds that tool; the bonus is an ordinary
// healing or one-roll damage Modifier gated on the tag. The wording is this project's own, shaped as the book row.
const TAG = "focus:herbalism-kit";
const MIN_ONE = {type: "max", terms: [{type: "constant", value: 1}, {type: "ability-modifier", ability: "wits"}]};
const option = {choice: {id: "focus", label: "WILDPATH.CASTOPTION.Focus"}, value: TAG, name: "Herbalism Kit", when: {hasFeature: "herbalism-kit"},
  effects: [{type: "add-tags", tags: [TAG]}]};
const healing = (value=MIN_ONE) => ({schemaVersion: 1, id: "kit-focus-healing", type: "Modifier",
  predicate: {all: [{tagsAll: [TAG]}, {not: {tagsAny: ["healing:temporary"]}}]},
  data: {domains: ["healing.spell"], modifierType: "untyped", valueExpression: value}});
const damage = (types, value=MIN_ONE) => ({schemaVersion: 1, id: "kit-focus-damage", type: "Modifier",
  predicate: {tagsAll: [TAG], tagsAny: types.map(type => `damage:${type}`)},
  data: {domains: ["damage.spell"], modifierType: "untyped", valueExpression: value, metadata: {oneRoll: true}}});
const SAVANT = "When you cast a spell with your herbalism kit as the spellcasting focus, you add a bonus to one roll of that spell:"
  + " a roll that restores Hit Points, or a damage roll that deals cold or poison damage. The bonus equals your Wisdom modifier"
  + " (minimum of +1).";

test("focusSpellBonus: a focus cast option and the Modifiers its tag gates", () => {
  assertReads(text => focusSpellBonus(text, "kit"), {reads: [
    {name: "healing and damage", text: SAVANT, expected: {castOption: option, rules: [healing(), damage(["cold", "poison"])]}},
    {name: "a damage list, no minimum", text: "Whenever it casts a spell using its herbalism kit as a spellcasting focus, one roll of the"
      + " spell that deals acid, fire, necrotic, or poison damage gains a bonus equal to its Wisdom modifier.",
    expected: {castOption: option, rules: [damage(["acid", "fire", "necrotic", "poison"], {type: "ability-modifier", ability: "wits"})]}},
    {name: "healing only", text: "If you cast a spell using your herbalism kit as your spellcasting focus, one roll of the spell that"
      + " restores Hit Points gains a bonus equal to your Wisdom modifier (minimum of +1).", expected: {castOption: option, rules: [healing()]}}
  ], misses: [
    {name: "no focus", text: "You gain a bonus to one roll of the spell that restores Hit Points, equal to your Wisdom modifier."},
    {name: "every roll, not one", text: "When you cast a spell with your herbalism kit as the spellcasting focus, its damage rolls that"
      + " deal poison damage gain a bonus equal to your Wisdom modifier."},
    {name: "no roll it can change", text: "When you cast a spell with your herbalism kit as the spellcasting focus, one roll of the spell"
      + " gains a bonus equal to your Wisdom modifier."}
  ]});
});

const BOOK = {license: "", rules: "2014", book: ""};
const feat = text => convertItem({_id: "testKitSavant000", name: "Kit Savant", type: "feat", img: "icons/svg/book.svg", effects: [],
  system: {source: BOOK, identifier: "kit", type: {value: "class", subtype: ""}, description: {value: `<p>${text}</p>`}, activities: {}}},
{licensed: () => true});

test("converted: the feat carries the focus option and its rules, no longer by hand", () => {
  const {items, notes} = feat(SAVANT);
  const [savant] = items;
  assert.deepEqual(savant.flags.wildpath.castOption, option);
  assert.deepEqual(savant.system.ruleElements, [healing(), damage(["cold", "poison"])]);
  assert.ok(!notes.some(note => note.startsWith("silent:")), notes.join("; "));
  const plain = feat("You know the uses of every herb in your region.");
  assert.equal(plain.items[0].flags.wildpath.castOption, undefined, "without the words, no option");
  assert.deepEqual(plain.items[0].system.ruleElements, []);
});

const SPELL = {schemaVersion: 1, id: "action:frost-mend", label: "Frost Mend", tags: ["spell", "damage:cold"],
  costs: {allOf: []}, range: {type: "self"}, targeting: {type: "self"},
  damage: [{id: "cold", expression: {type: "dice", count: 1, faces: 8}, damageType: "cold", provenance: "spell-base"}],
  healing: [{id: "mend", expression: {type: "constant", value: 4}}]};
const caster = kitActive => {
  const savant = feat(SAVANT).items[0];
  const kit = {id: "kit", type: "gear", name: "Herbalism Kit", system: {active: kitActive, ruleElements: []},
    flags: {wildpath: {source: {identifier: "herbalism-kit"}}}};
  // The Action the kit brings, as a converted tool's: always active, with the kit's own identifier.
  const kitAction = {id: "kit-action", type: "action", name: "Herbalism Kit", system: {active: true, ruleElements: []},
    flags: {wildpath: {grantedBy: "kit", source: {identifier: "herbalism-kit"}}}};
  const actor = Object.assign(Object.create(WildPathActor.prototype), {id: "druid", uuid: "Actor.druid", effects: [], statuses: new Set(),
    flags: {}, system: {abilities: {wits: {value: 16}}, resources: {action: {value: 1, max: 1}}, pools: []},
    items: [{...savant, id: savant._id, uuid: `Actor.druid.Item.${savant._id}`, system: {...savant.system, active: true}}, kit, kitAction]});
  actor.allApplicableEffects = () => [];
  return actor;
};

test("the focus is offered while its creature holds the tool, and its tag gates the bonus", () => {
  const actor = caster(true);
  const offered = withCastOptions(SPELL, actor).configuration.find(entry => entry.id === "focus");
  assert.deepEqual([offered.label, offered.options.map(entry => [entry.id, entry.labelData?.name])],
    ["WILDPATH.CASTOPTION.Focus", [["none", undefined], [TAG, "Herbalism Kit"]]]);
  assert.equal(withCastOptions(SPELL, caster(false)).configuration, undefined,
    "a kit carried but not equipped: no focus to choose, though the Action it brought is active");
  const configured = value => resolveActionConfiguration({definition: withCastOptions(SPELL, actor), actorSystem: actor.system,
    choices: {focus: value}}).configuration.effectiveDefinition;
  assert.ok(configured(TAG).tags.includes(TAG));
  const through = actionCombatStatistics(actor, configured(TAG));
  assert.deepEqual([through.damage?.modifierTotal, through.damage?.modifierOneRoll, through.healing], [3, 3, {modifierTotal: 3}]);
  const without = actionCombatStatistics(actor, configured("none"));
  assert.deepEqual([without.damage, without.healing], [null, undefined], "None: no bonus");
  const fire = actionCombatStatistics(actor, {...configured(TAG), tags: [...configured(TAG).tags.filter(tag => tag !== "damage:cold"), "damage:fire"]});
  assert.equal(fire.damage, null, "a type it does not list");
  const temporary = actionCombatStatistics(actor, {...configured(TAG), damage: [],
    healing: [{id: "ward", expression: {type: "constant", value: 4}, healingType: "temporary"}]});
  assert.equal(temporary.healing, undefined, "Temporary Hit Points are not Hit Points restored");
});
