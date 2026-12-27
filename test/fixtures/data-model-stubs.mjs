/** `foundry.abstract` and `foundry.data` as the real data models need them on import; a field records what it holds. */
class Field { constructor(options) { this.options = options; } }
class Container { constructor(fields, options) { Object.assign(this, {fields, options}); } }
export const dataModelStubs = {
  abstract: {TypeDataModel: class { static defineSchema() { return {}; } prepareBaseData() {} prepareDerivedData() {} }},
  data: {fields: {SchemaField: Container, ArrayField: Container, SetField: Container, NumberField: Field, StringField: Field,
    BooleanField: Field, HTMLField: Field, ObjectField: Field, AnyField: Field}, ActiveEffectTypeDataModel: class {}}
};
