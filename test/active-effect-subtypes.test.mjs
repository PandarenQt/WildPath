import {readFileSync} from "node:fs";
import {test} from "node:test";
import assert from "node:assert/strict";
import {fileURLToPath} from "node:url";
import {runInNewContext} from "node:vm";
import {startupStatusEffects} from "./fixtures/foundry-document-persistence.mjs";

const RESERVED_ACTIVE_EFFECT_SUBTYPES = new Set(["base"]);

class FakeDataField {
  constructor(...args) {
    this.args = args;
  }
}

class FakeSchemaField extends FakeDataField {
  constructor(fields={}, options={}) {
    super(fields, options);
    this.fields = fields;
    this.options = options;
  }
}

class FakeArrayField extends FakeDataField {
  constructor(element, options={}) {
    super(element, options);
    this.element = element;
    this.options = options;
  }
}

class FakeActiveEffectTypeDataModel {
  static defineSchema() {
    return {
      changes: new FakeArrayField(new FakeSchemaField({
        type: new FakeDataField({required: true}),
        phase: new FakeDataField({required: true}),
        priority: new FakeDataField({required: true, integer: true})
      }))
    };
  }
}

function readProjectText(path) {
  return readFileSync(fileURLToPath(new URL(`../${path}`, import.meta.url)), "utf8");
}

function activeEffectManifestTypes() {
  const manifest = JSON.parse(readProjectText("system.json"));
  return Object.keys(manifest.documentTypes?.ActiveEffect ?? {}).sort();
}

/** CONFIG.ActiveEffect as wildpath.mjs's own lines set it, with stand-in classes. */
function startupActiveEffect() {
  const source = readProjectText("wildpath.mjs");
  const start = source.indexOf("  CONFIG.ActiveEffect.dataModels = {"), end = source.indexOf("  // Dragged Tokens", start);
  assert.ok(start >= 0 && end > start, "wildpath.mjs sets CONFIG.ActiveEffect.dataModels, then comes to its Tokens");
  const CONFIG = {ActiveEffect: {}};
  runInNewContext(source.slice(start, end), {CONFIG, WildPathBaseEffect: "generic", WildPathConditionEffect: "condition"});
  return {...CONFIG.ActiveEffect, dataModels: {...CONFIG.ActiveEffect.dataModels}};
}

function installFoundryDataModelStub() {
  const previousFoundry = globalThis.foundry;
  globalThis.foundry = {
    data: {
      ActiveEffectTypeDataModel: FakeActiveEffectTypeDataModel,
      fields: {
        SchemaField: FakeSchemaField,
        NumberField: FakeDataField,
        StringField: FakeDataField,
        ArrayField: FakeArrayField,
        SetField: FakeDataField,
        BooleanField: FakeDataField,
        ObjectField: FakeDataField, AnyField: FakeDataField
      }
    }
  };
  return () => {
    if ( previousFoundry === undefined ) delete globalThis.foundry;
    else globalThis.foundry = previousFoundry;
  };
}

test("WildPath manifest does not register reserved ActiveEffect subtypes", () => {
  const activeEffectTypes = activeEffectManifestTypes();

  assert.deepEqual(activeEffectTypes, ["condition", "effect"]);
  assert.equal(activeEffectTypes.some(type => RESERVED_ACTIVE_EFFECT_SUBTYPES.has(type)), false);
});

test("ActiveEffect runtime data models are the manifest's, and Foundry's own for an effect made without a type", () => {
  const activeEffectTypes = activeEffectManifestTypes();
  const {dataModels, defaultType} = startupActiveEffect();

  assert.deepEqual(Object.keys(dataModels).sort(), ["base", ...activeEffectTypes]);
  assert.deepEqual(dataModels, {base: "generic", effect: "generic", condition: "condition"}, "each type has its own model");
  assert.equal(defaultType, "effect");
  assert.equal(activeEffectTypes.includes(defaultType), true);
  assert.equal(RESERVED_ACTIVE_EFFECT_SUBTYPES.has(defaultType), false);
});

test("WildPath ActiveEffect data models preserve inherited V14 changes schema", async () => {
  const restoreFoundry = installFoundryDataModelStub();
  try {
    const {default: WildPathBaseEffect} = await import("../module/data/active-effect/base.mjs");
    const {default: WildPathConditionEffect} = await import("../module/data/active-effect/condition.mjs");

    assert.equal(Object.getPrototypeOf(WildPathBaseEffect), FakeActiveEffectTypeDataModel);
    assert.equal(WildPathConditionEffect.prototype instanceof WildPathBaseEffect, true);

    const baseSchema = WildPathBaseEffect.defineSchema();
    assert.ok(baseSchema.changes, "generic ActiveEffect schema should keep inherited changes");
    assert.ok(baseSchema.changes.element.fields.type, "changes entries should keep Foundry change type");
    assert.ok(baseSchema.changes.element.fields.phase, "changes entries should keep Foundry change phase");
    assert.ok(baseSchema.changes.element.fields.priority, "changes entries should keep Foundry change priority");
    assert.ok(baseSchema.modifiers, "generic ActiveEffect schema should keep WildPath modifiers");
    assert.ok(baseSchema.ruleElements, "generic ActiveEffect schema should keep WildPath ruleElements");

    const conditionSchema = WildPathConditionEffect.defineSchema();
    assert.ok(conditionSchema.changes, "condition ActiveEffect schema should inherit changes");
    assert.ok(conditionSchema.modifiers, "condition ActiveEffect schema should inherit WildPath modifiers");
    assert.ok(conditionSchema.ruleElements, "condition ActiveEffect schema should inherit WildPath ruleElements");
    assert.ok(conditionSchema.type, "condition ActiveEffect schema should add condition type");
    assert.ok(conditionSchema.level, "condition ActiveEffect schema should add condition level");
    assert.ok(conditionSchema.dot, "condition ActiveEffect schema should preserve legacy dot data");
  } finally {
    restoreFoundry();
  }
});

test("WildPath status effects create condition ActiveEffects", async () => {
  const registry = {legacy: {id: "legacy"}};
  const statuses = await startupStatusEffects(undefined, registry);
  assert.equal(statuses, registry, "Keep the Foundry registry identity");
  assert.equal(statuses.legacy, undefined);
  assert.equal(statuses.prone.id, "prone", "V14 looks up conditions by ID");
  for ( const status of Object.values(statuses) ) {
    assert.equal(status.type, "condition");
    assert.deepEqual({...status.system}, {type: status.id, level: null});
  }
});

test("an effect whose duration runs out is deleted once by V14's registry, not left on its creature marked expired", () => {
  // V14's default "update" leaves it as an inactive document (Haste's lethargy Incapacitated stayed on the sheet).
  assert.equal(startupActiveEffect().expiryAction, "delete");
  // No second, hand-rolled deletion of an expired effect beside the registry's own.
  assert.doesNotMatch(readProjectText("module/resolvers/foundry-multiplayer-runtime.mjs"), /duration\?\.expired/u);
});

test("WildPath startup uses V14 sheet registration API instead of deprecated globals", () => {
  const source = readProjectText("wildpath.mjs");
  const registrations = source.match(/DocumentSheetConfig\.registerSheet\(/gu) ?? [];

  assert.doesNotMatch(source, /\bActors\.registerSheet\(/u);
  assert.doesNotMatch(source, /\bItems\.registerSheet\(/u);
  assert.equal(registrations.length, 4);
  assert.match(source, /DocumentSheetConfig\.registerSheet\(WildPathActor,\s*"wildpath",\s*WildPathActorSheet/u);
  assert.match(source, /DocumentSheetConfig\.registerSheet\(WildPathActor,\s*"wildpath",\s*WildPathVehicleSheet/u);
  assert.match(source, /DocumentSheetConfig\.registerSheet\(WildPathItem,\s*"wildpath",\s*WildPathItemSheet/u);
  assert.match(source, /DocumentSheetConfig\.registerSheet\(WildPathActiveEffect,\s*"wildpath",\s*WildPathEffectSheet/u);
});
