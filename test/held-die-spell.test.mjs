import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {effectAddedDice, effectSpellDice} from "../module/helpers/effect-sources.mjs";
import {withCastOptions} from "../module/helpers/cast-options.mjs";
import {resolveActionConfiguration} from "../module/helpers/action-configuration.mjs";
import {convertItem} from "../scripts/content/dnd5e-to-wildpath.mjs";
import {concentrationOffer, withAddedDice} from "../module/resolvers/foundry-multiplayer-runtime.mjs";
import {withFoundryActorSystem} from "./fixtures/foundry-actor-system.mjs";

// Gap cluster p-insp-spell (Tasha's Magical Inspiration): a held die (an effect's `addDie`) added to one creature's damage
// or healing from a spell its holder casts, while `addDie.spell` holds (its giver has the feature), spent as it completes.
const feature = identifier => ({system: {active: true}, flags: {wildpath: {source: {identifier}}}});
const giverHas = identifier => ({related: {creature: "giver", predicate: {hasFeature: identifier}}});
const bard = {uuid: "Actor.bard", documentName: "Actor", items: [], system: {}};

function withBard(t, items) {
  const previous = globalThis.fromUuidSync;
  bard.items = items;
  globalThis.fromUuidSync = uuid => ((uuid === "Actor.bard") ? bard : null);
  t.after(() => { if ( previous === undefined ) delete globalThis.fromUuidSync; else globalThis.fromUuidSync = previous; });
}

const inspired = (addDie, id="inspired") => ({id, name: "Inspired", flags: {wildpath: {conditionEffect: {conditionId: `custom:${id}`,
  sourceRef: "Actor.bard", metadata: {addDie: {faces: 8, ...addDie}}}}}});

test("effectSpellDice: the die goes on a spell while addDie.spell holds for its giver, whatever addDie.tests names", t => {
  withBard(t, []);
  const spell = giverHas("magical-inspiration");
  assert.equal(effectSpellDice(inspired({spell}), {}), null, "its bard lacks the feature");
  bard.items = [feature("magical-inspiration")];
  assert.deepEqual(effectSpellDice(inspired({spell}), {}), {number: 1, faces: 8}, "its bard has it");
  assert.deepEqual(effectSpellDice(inspired({spell: true, tests: ["attack"], number: 2}), {}), {number: 2, faces: 8},
    "true, and a d20 list does not narrow it");
  assert.equal(effectSpellDice(inspired({}), {}), null, "no spell key: d20 tests only");
  assert.equal(effectSpellDice({...inspired({spell: true}), disabled: true}, {}), null, "a disabled effect");
  assert.deepEqual(effectAddedDice(inspired({spell}), {}, {test: "save"}), {number: 1, faces: 8}, "its d20 use is unchanged");
});

const SPELL = {schemaVersion: 1, id: "action:frost-ray", label: "Frost Ray", tags: ["spell"], costs: {allOf: []},
  range: {type: "ranged", normal: {value: 60, unit: "ft"}}, targeting: {type: "single", required: true, count: 1},
  damage: [{id: "cold", expression: {type: "dice", number: 2, faces: 6}, damageType: "cold", provenance: "spell-base"},
    {id: "acid", expression: {type: "dice", number: 1, faces: 4}, damageType: "acid", provenance: "spell-base"}]};
const MEND = {...SPELL, id: "action:mend", label: "Mend", damage: [], healing: [{id: "mend", expression: {type: "dice", number: 1, faces: 8}}]};
const caster = effects => ({id: "caster", uuid: "Actor.caster", items: [], effects, flags: {}, system: {pools: []}});

test("a held die is a cast choice: added to the spell's damage (its first part's type) or its healing, for one creature, then spent", t => {
  withBard(t, [feature("magical-inspiration")]);
  const actor = caster([inspired({spell: giverHas("magical-inspiration")})]);
  const offered = withCastOptions(SPELL, actor).configuration.find(entry => entry.id === "held-die:inspired");
  assert.deepEqual([offered.label, offered.defaultValue, offered.options.map(option => [option.id, option.label, option.labelData])],
    ["WILDPATH.CASTOPTION.HeldDie", "none", [["none", "WILDPATH.CASTOPTION.None", undefined],
      ["add", "WILDPATH.INSPIRATION.AddDie", {name: "Inspired", number: 1, faces: 8}]]]);
  const configured = (definition, value) => resolveActionConfiguration({definition: withCastOptions(definition, actor), actorSystem: actor.system,
    choices: {"held-die:inspired": value}}).configuration.effectiveDefinition;
  const added = configured(SPELL, "add");
  const part = ({id, expression, damageType, provenance, metadata}) => ({id, expression, ...(damageType ? {damageType, provenance} : {}), metadata});
  assert.deepEqual(part(added.damage.at(-1)), {id: "held-die:inspired", expression: {type: "dice", number: 1, faces: 8}, damageType: "cold",
    provenance: "additional", metadata: {oneTarget: true, followsAttackType: true, sourceName: "Inspired"}});
  assert.ok(added.tags.includes("spent-effect:inspired"), "its tag spends the effect as the cast completes");
  const plain = configured(SPELL, "none");
  assert.deepEqual([plain.damage.length, plain.tags.includes("spent-effect:inspired")], [2, false], "None: nothing added, nothing spent");
  const healed = configured(MEND, "add");
  assert.deepEqual(part(healed.healing.at(-1)), {id: "held-die:inspired", expression: {type: "dice", number: 1, faces: 8},
    metadata: {oneTarget: true, sourceName: "Inspired"}});

  const none = definition => withCastOptions(definition, actor).configuration?.some(entry => entry.id === "held-die:inspired") ?? false;
  assert.equal(none({...MEND, healing: [{id: "ward", healingType: "temporary", expression: {type: "constant", value: 5}}]}), false,
    "Temporary Hit Points restore none");
  assert.equal(none({...MEND, healing: [{id: "drain", appliesTo: "source", expression: {type: "constant", value: 5}}]}), false,
    "its own user's healing is no target's");
  assert.equal(none({...SPELL, tags: ["weapon"]}), false, "not a spell");
  assert.equal(none({...SPELL, damage: []}), false, "neither damage nor healing");
  assert.equal(none({...SPELL, metadata: {followUp: true}}), false, "a follow-up of a spell already cast is no cast");
  bard.items = [];
  assert.equal(none(SPELL), false, "its bard without the feature");
});

test("a held die on a spell takes the damage type its first part is configured to, a chosen one included", t => {
  withBard(t, [feature("magical-inspiration")]);
  const actor = caster([inspired({spell: giverHas("magical-inspiration")})]);
  const orb = {...SPELL, configuration: [{id: "damage-type-1", type: "damage-type", label: "Damage type", required: true,
    allowedDamageTypes: ["cold", "fire"], effects: [{type: "replaceDamageType", componentIds: ["cold"], damageTypeChoiceId: "damage-type-1"}]}]};
  const configured = resolveActionConfiguration({definition: withCastOptions(orb, actor), actorSystem: actor.system,
    choices: {"damage-type-1": "fire", "held-die:inspired": "add"}}).configuration.effectiveDefinition;
  assert.deepEqual(configured.damage.map(part => [part.id, part.damageType]), [["cold", "fire"], ["acid", "acid"], ["held-die:inspired", "fire"]]);
});

test("a held die its cast already spends is not offered again on that spell's own attack roll", () => {
  const roller = {id: "caster", name: "Caster", effects: [{id: "inspired", name: "Inspired", flags: {wildpath: {conditionEffect: {
    conditionId: "custom:inspired", metadata: {addDie: {faces: 8}}}}}}]};
  const offered = tags => withAddedDice(null, roller, null, {chooser: "source-controller", test: "attack", tags})?.options.map(option => option.value) ?? [];
  assert.deepEqual(offered([]), ["add:inspired"]);
  assert.deepEqual(offered(["spell", "spent-effect:inspired"]), [], "spent by the cast: not twice");
  assert.deepEqual(offered(["spent-effect:other"]), ["add:inspired"], "another effect's tag");
});

test("a held die its cast already spends is not offered again on its caster's own save, Concentration's included", () => {
  const caster = withFoundryActorSystem({id: "caster", uuid: "Actor.caster", name: "Caster", statuses: new Set(), items: [],
    system: {resources: {}, pools: [], abilities: {fortitude: {value: 10}}},
    effects: [{id: "inspired", name: "Inspired", statuses: new Set(), flags: {wildpath: {conditionEffect: {conditionId: "custom:inspired",
      metadata: {addDie: {faces: 8}}}}}}],
    getStatistic: () => ({totalModifier: 0}), getRollModes: () => [], getRollOutcomes: () => []});
  const offered = spentTags => concentrationOffer(caster, null, {actors: [caster]}, {spentTags})?.options.map(option => option.value) ?? [];
  assert.deepEqual(offered([]), ["add:inspired"]);
  assert.deepEqual(offered(["spell", "spent-effect:inspired"]), [], "spent by the cast: not twice");
});

test("the converter: Bardic Inspiration's die goes on a spell while its bard has Magical Inspiration, which is no silent feature", () => {
  const packed = JSON.parse(readFileSync("packs/_source/srd-items/bardic-inspiration-phbbrdBardicInsp.json", "utf8"));
  assert.deepEqual(packed.system.definition.effects[0].metadata.addDie.spell, giverHas("magical-inspiration"));
  // Synthetic text in its own words: the feature is read by the dice its bard gives, so it is not noted by hand.
  const feat = identifier => convertItem({_id: "testMagicalIns01", name: "Magical Inspiration", type: "feat", effects: [],
    system: {identifier, source: {license: "", rules: "2014", book: "Test"}, activities: {},
      description: {value: "<p>A creature holding your inspiration die can roll it when it casts a spell, adding the roll to the"
        + " damage or to the Hit Points that one creature the spell reaches would regain.</p>"}}}, {licensed: () => true});
  assert.deepEqual(feat("magical-inspiration").notes, []);
  assert.deepEqual(feat("another-feature").notes, ["silent: its text names a rule that is not converted (by hand)"], "another identifier still is");
});
