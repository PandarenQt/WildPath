import {test} from "node:test";
import assert from "node:assert/strict";
import {srdItem} from "./fixtures/packed.mjs";
import {setGlobals} from "./fixtures/restore-globals.mjs";

// Only the globals needed to import the real ActiveEffect class; no Foundry schema emulation.
globalThis.ActiveEffect = class {
  get isSuppressed() { return false; }
  _onCreate() {}
  static async _onCreateOperation() {}
  _onDelete() {}
};
const {default: WildPathActiveEffect} = await import("../module/documents/active-effect.mjs");
const {CUSTOM_EFFECT_CONTENT_KEYS, validateActionDefinition} = await import("../module/helpers/action-definitions.mjs");
const {effectActionDefinition, effectGrantedItems} = await import("../module/helpers/effect-sources.mjs");
const {resolveActionConfiguration} = await import("../module/helpers/action-configuration.mjs");
const {evaluatePredicate} = await import("../module/helpers/predicates.mjs");
const {requiresContext} = await import("../module/helpers/combat.mjs");
const {RESERVED_SPELL_FLAGS} = await import("../module/helpers/spellcasting.mjs");

const SPELL_DC = {type: "add", terms: [{type: "constant", value: 8}, {type: "proficiency-bonus"}, {type: "spellcasting-modifier"}]};

/** A Dragon's Breath-style exhale: the cast's slot and damage type as tokens, its giver's DC, its own pool (`{item}`). */
const exhale = (extra={}) => ({name: "Breath (Exhale)", type: "action", system: {ruleElements: [], definition: {schemaVersion: 1,
  id: "action:breath-exhale", label: "Breath (Exhale)", tags: ["damage:{{damage-type-1}}"],
  costs: {allOf: [{capability: "action", amount: 1}, {capability: "breath.{item}", amount: 1}]},
  range: {type: "self"}, targeting: {type: "area"}, area: {shape: "cone", size: {value: 15, unit: "ft"}},
  save: {ability: "agility", dc: {fromSource: true, valueExpression: SPELL_DC}},
  damage: [{id: "damage-1", damageType: "{{damage-type-1}}", saveOutcomePolicy: {success: "half", failure: "full"},
    expression: {type: "table", key: {type: "constant", value: "{{spell-slot}}"}, default: {type: "dice", number: 3, faces: 6},
      rows: {"2": {type: "dice", number: 3, faces: 6}, "4": {type: "dice", number: 5, faces: 6}}}}],
  metadata: {followUp: true}, ...extra}}});

const cast = (grantedActions=[exhale()]) => ({schemaVersion: 1, id: "action:breath", label: "Breath", costs: {allOf: []},
  range: {type: "touch", distance: {value: 5, unit: "ft"}}, targeting: {type: "single", required: true, count: 1},
  effects: [{id: "breath", type: "effect", name: "Breath", ruleElements: [], grantedActions}]});

test("a custom effect's grantedActions: only its shape is checked before binding, its tokens and all", () => {
  const accepted = validateActionDefinition(cast());
  assert.equal(accepted.ok, true, JSON.stringify(accepted.errors));
  assert.equal(accepted.definition.effects[0].grantedActions[0].system.definition.damage[0].damageType, "{{damage-type-1}}",
    "kept as written for binding");
  assert.ok(CUSTOM_EFFECT_CONTENT_KEYS.includes("grantedActions"), "a content key: another value replaces the effect");
  const refused = grantedActions => validateActionDefinition(cast(grantedActions)).errors.map(entry => entry.path);
  assert.deepEqual(refused({name: "x"}), ["effects.0.grantedActions"], "not a list");
  assert.deepEqual(refused([{...exhale(), name: " "}]), ["effects.0.grantedActions.0.name"]);
  assert.deepEqual(refused([{...exhale(), type: "gear"}]), ["effects.0.grantedActions.0.type"]);
  assert.deepEqual(refused([{name: "x", system: {definition: "no"}}]), ["effects.0.grantedActions.0.system.definition"]);
  assert.deepEqual(refused([{...exhale(), system: {...exhale().system, ruleElements: [{type: "Nonsense", id: "x"}]}}]),
    ["effects.0.grantedActions.0.system.ruleElements.0"]);
  assert.deepEqual(refused([{name: "x", system: {definition: {}}}]), [], "a type left out is an Action");
});

test("bindChoice fills a cast's slot (a number) and damage type into its granted Action", () => {
  const slot = srdItem("magic-weapon-phbsplMagicWeapo")
    .system.definition.configuration.find(choice => choice.id === "spell-slot");
  const definition = {...cast(), configuration: [slot, {id: "damage-type-1", type: "damage-type", label: "Damage type", required: true,
    allowedDamageTypes: ["fire", "cold"], effects: [{type: "bindChoice"}]}]};
  const resolved = resolveActionConfiguration({definition: validateActionDefinition(definition).definition,
    actorSystem: {resources: {}, pools: [{id: "spell-slot.4", value: 1, max: 1}]},
    choices: {"spell-slot": {resourceId: "spell-slot.4"}, "damage-type-1": "fire"}});
  assert.equal(resolved.ok, true, JSON.stringify(resolved.errors));
  const granted = resolved.configuration.effectiveDefinition.effects[0].grantedActions[0].system.definition;
  assert.deepEqual(granted.damage[0].expression.key, {type: "constant", value: 4}, "the slot's level, a number");
  assert.equal(granted.damage[0].damageType, "fire");
  assert.deepEqual(granted.tags, ["damage:fire"]);
});

const giver = {uuid: "Actor.caster", system: {spellcasting: {modifier: 3}, attributes: {proficiency: 3}, details: {level: 5}}};
const fromUuidSync = uuid => ((uuid === "Actor.caster") ? giver : null);
const breathEffect = (grantedActions=[bound()], extra={}) => ({id: "effect-breath", name: "Breath", system: {level: 1},
  flags: {wildpath: {conditionEffect: {conditionId: "action:breath:breath", sourceRef: "Actor.caster",
    definition: {name: "Breath", custom: true, grantedActions}}}}, ...extra});
/** The exhale as the cast bound it: slot 4, fire. */
function bound(extra) {
  return JSON.parse(JSON.stringify(exhale(extra)).replaceAll("\"{{spell-slot}}\"", "4").replaceAll("{{damage-type-1}}", "fire"));
}

test("effectActionDefinition: its giver's DC worked out now, its effect's level; none without a giver", () => {
  const action = {save: {ability: "agility", dc: {fromSource: true, valueExpression: SPELL_DC}}, count: "{{level}}"};
  const effect = {system: {level: 3}, flags: {wildpath: {conditionEffect: {sourceRef: "Actor.caster"}}}};
  assert.deepEqual(effectActionDefinition(effect, action, {fromUuidSync}), {save: {ability: "agility", dc: {value: 14}}, count: 3});
  assert.equal(effectActionDefinition(effect, action, {fromUuidSync: () => null}), null);
  assert.deepEqual(effectActionDefinition(effect, {save: {dc: {value: 12}}}, {fromUuidSync: () => null}), {save: {dc: {value: 12}}},
    "a fixed DC needs no giver");
});

test("effectGrantedItems: one Action Item per entry, its own id and pool, gated on the effect's status, flagged as its", () => {
  let next = 0;
  const randomID = () => `granted${++next}`;
  const {items, refused} = effectGrantedItems(breathEffect([bound(), bound({requires: {tagsAny: ["x"]}})]), {fromUuidSync, randomID});
  assert.deepEqual(refused, []);
  assert.deepEqual(items.map(item => [item._id, item.type, item.system.active, item.flags.wildpath.grantedByEffect]),
    [["granted1", "action", true, "effect-breath"], ["granted2", "action", true, "effect-breath"]]);
  const [first, second] = items.map(item => item.system.definition);
  assert.deepEqual(first.save.dc, {value: 14}, "8 + 3 + 3, its caster's");
  assert.deepEqual(first.costs.allOf[1], {capability: "breath.granted1", amount: 1}, "{item}: its own pool");
  assert.deepEqual(first.requires, {hasCondition: "action:breath:breath"});
  assert.deepEqual(second.requires, {all: [{tagsAny: ["x"]}, {hasCondition: "action:breath:breath"}]}, "its own kept beside the gate");

  // Usable only while its creature has the effect's status (a disabled or suppressed one gives none in V14).
  const usable = statuses => evaluatePredicate(first.requires, requiresContext({statuses: new Set(statuses), effects: []})).ok;
  assert.equal(usable(["action:breath:breath"]), true);
  assert.equal(usable([]), false, "another creature holding a copy, or the effect off");
});

test("effectGrantedItems: a bound definition that is not a valid Action, or a giver's DC with no giver, is refused and named", () => {
  const broken = bound();
  broken.system.definition.damage[0].damageType = "{{damage-type-1}}";
  const {items, refused} = effectGrantedItems(breathEffect([broken, bound()]), {fromUuidSync, randomID: () => "id"});
  assert.equal(items.length, 1);
  assert.equal(refused[0].name, "Breath (Exhale)");
  assert.match(refused[0].reason, /damage\.0\.damageType/);
  const orphan = effectGrantedItems(breathEffect(), {fromUuidSync: () => null, randomID: () => "id"});
  assert.deepEqual([orphan.items, orphan.refused], [[], [{name: "Breath (Exhale)", reasonKey: "WILDPATH.NOTICE.GrantedActionNoGiver"}]],
    "a giver gone is named by a lang key, not English");
});

/** An Actor holding effects and Items, recording what it is asked to create and delete. */
function holder() {
  const actor = {documentName: "Actor", created: [], deleted: [], items: [
    {id: "gear-action", flags: {wildpath: {grantedBy: "effect-breath"}}},
    {id: "other-breath", flags: {wildpath: {grantedByEffect: "effect-other"}}}],
  async createEmbeddedDocuments(type, data, options) {
    this.created.push([type, data, options]);
    this.items.push(...data.map(entry => ({id: entry._id, flags: entry.flags})));
  },
  async deleteEmbeddedDocuments(type, ids) { this.deleted.push([type, ids]); }};
  return actor;
}
const effectDoc = (parent, data) => Object.assign(Object.create(WildPathActiveEffect.prototype), {parent}, data);

test("Unconscious brings Prone before its creation resolves, once, by the creating client, and not in an undo", async t => {
  setGlobals(t, {game: {user: {id: "gm"}}});
  const given = async ({operation={}, user="gm", effects=[]}={}) => {
    const parent = {effects, async toggleCondition(type) { await new Promise(setImmediate); this.effects = [...this.effects, {system: {type}}]; }};
    const unconscious = {parent, system: {type: "unconscious"}};
    await WildPathActiveEffect._onCreateOperation([unconscious, unconscious], operation, {id: user});
    return parent.effects.map(effect => effect.system.type);
  };
  assert.deepEqual([await given(), await given({user: "player"}), await given({operation: {wildpath: {rollback: true}}}),
    await given({effects: [{system: {type: "prone"}}]})], [["prone"], [], [], ["prone"]]);
});

test("the creating client gives an effect's Actions to its Actor; another client and an effect on an Item give none", async t => {
  const warnings = [];
  setGlobals(t, {game: {user: {id: "gm"}, i18n: {format: (key, data) => `${key} ${JSON.stringify(data)}`, localize: key => `<${key}>`}},
    ui: {notifications: {warn: message => warnings.push(message)}}, fromUuidSync,
    foundry: {...globalThis.foundry, utils: {...globalThis.foundry?.utils, randomID: () => "made"}}});
  const actor = holder();
  const broken = bound();
  broken.system.definition.damage[0].damageType = "{{damage-type-1}}";
  effectDoc(actor, breathEffect([bound(), broken]))._onCreate({}, {}, "gm");
  assert.equal(actor.created.length, 1);
  const [type, data, options] = actor.created[0];
  assert.deepEqual([type, data.map(entry => entry._id), options], ["Item", ["made"], {keepId: true}]);
  assert.equal(warnings.length, 1, "the refused one named to its user");
  assert.match(warnings[0], /GrantedActionRefused.*Breath \(Exhale\)/);
  warnings.length = 0;
  globalThis.fromUuidSync = () => null;
  effectDoc(holder(), breathEffect())._onCreate({}, {}, "gm");
  globalThis.fromUuidSync = fromUuidSync;
  assert.match(warnings[0] ?? "", /"reason":"<WILDPATH\.NOTICE\.GrantedActionNoGiver>"/, "a giver gone, localized");

  effectDoc(actor, breathEffect())._onCreate({}, {}, "player");
  const onItem = {documentName: "Item", createEmbeddedDocuments: () => assert.fail("an Item holds no Action Items")};
  effectDoc(onItem, breathEffect())._onCreate({}, {}, "gm");
  effectDoc(actor, breathEffect([]))._onCreate({}, {}, "gm");
  assert.equal(actor.created.length, 1, "another client, an Item parent and no grants create nothing");

  // Its deletion takes only its own: not another effect's, not a gear Item's (`grantedBy`).
  effectDoc(actor, breathEffect())._onDelete({}, "player");
  assert.deepEqual(actor.deleted, [], "another client deletes nothing");
  effectDoc(actor, breathEffect())._onDelete({}, "gm");
  assert.deepEqual(actor.deleted, [["Item", ["made"]]]);
  effectDoc({documentName: "Item", items: [{id: "x", flags: {wildpath: {grantedByEffect: "effect-breath"}}}],
    deleteEmbeddedDocuments: () => assert.fail("not on an Item")}, breathEffect())._onDelete({}, "gm");
});

test("a granted Action's effect id is a reserved flag: a spell choice may not mark spells with it", () => {
  assert.ok(RESERVED_SPELL_FLAGS.includes("grantedByEffect"));
});

test("the committed effect keeps its grantedActions, and another value replaces it (its Actions with it)", async () => {
  const {planStagedActionResolution} = await import("../module/resolvers/action-pipeline-resolver.mjs");
  const {commitConditionEffectMutationPlan} = await import("../module/resolvers/condition-effect-commit-resolver.mjs");
  const plan = grantedActions => {
    const definition = {...cast(grantedActions), targeting: {type: "self"}};
    return planStagedActionResolution({id: "resolution:breath", actorSystem: {resources: {}, pools: []},
      action: {id: definition.id, type: "action", name: "Breath", system: {definition}}, source: {actorId: "caster"},
      targets: [{id: "caster", actorId: "actor-caster"}]}).state.mutationPlans.find(entry => entry.type === "conditionEffect");
  };
  const effects = [];
  const actor = {effects, deleted: 0, async createEmbeddedDocuments(type, documents) {
    const made = documents.map((data, index) => ({...structuredClone(data), id: `effect-${effects.length + index}`,
      async delete() { actor.deleted++; effects.splice(effects.indexOf(this), 1); return true; }}));
    effects.push(...made);
    return made;
  }};
  assert.equal((await commitConditionEffectMutationPlan(actor, plan([bound()]))).ok, true);
  assert.equal(effects[0].flags.wildpath.conditionEffect.definition.grantedActions[0].name, "Breath (Exhale)");
  const cold = JSON.parse(JSON.stringify(bound()).replaceAll("fire", "cold"));
  assert.equal((await commitConditionEffectMutationPlan(actor, {...plan([cold]), existingEffectId: null})).ok, true);
  assert.deepEqual([effects.length, actor.deleted], [1, 1], "a new breath replaces the old");
  assert.equal(effects[0].flags.wildpath.conditionEffect.definition.grantedActions[0].system.definition.damage[0].damageType, "cold");
});
