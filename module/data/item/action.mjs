import WildPathBaseItem from "./base.mjs";
import {WILDPATH} from "../../config.mjs";
import {actionDefinitionField, identificationFields} from "../fields.mjs";
import {
  actionDefinitionActivationCost,
  actionDefinitionFromItem
} from "../../helpers/action-definitions.mjs";
import {computeActionCostMap, computeActivationCost} from "../../helpers/actions.mjs";

const {SchemaField, NumberField, ArrayField, StringField, BooleanField} = foundry.data.fields;

/**
 * A spendable Action: the primary vehicle for BG3-style action-economy costs.
 * Costs are expressed as resource deltas so the Action runtime can spend them through
 * the same generic `spendResource` chokepoint used everywhere else.
 */
export default class WildPathAction extends WildPathBaseItem {

  /** @inheritDoc */
  static defineSchema() {
    const costs = {};
    for ( const id of WILDPATH.ACTION_COST_RESOURCES ) {
      costs[id] = new NumberField({required: true, integer: true, initial: 0, min: 0});
    }
    return {
      ...super.defineSchema(),
      definition: actionDefinitionField(),
      // A spell of 1st level or higher is cast only while prepared (2024, G8; helpers/spellcasting.mts `preparesSpell`).
      prepared: new BooleanField({required: true, initial: true}),
      // An object that is an Action (a potion, a magic weapon) can be unidentified, as gear can.
      ...identificationFields(),
      cost: new SchemaField({
        ...costs,
        /** Additional, freeform resource costs (e.g. a custom "ki" pool). */
        custom: new ArrayField(new SchemaField({
          resource: new StringField({required: true, blank: false}),
          amount: new NumberField({required: true, integer: true, initial: 1, min: 0})
        }))
      })
    };
  }

  /* -------------------------------------------- */

  /**
   * Compute the full set of resource deltas this action would spend, expressed as a plain
   * `{resourceId: amount}` map suitable for `WildPathActor#spendResources`. Delegates to the
   * pure, unit-tested `computeActionCostMap` helper (see helpers/actions.mjs).
   * @returns {Record<string, number>}
   */
  getCostMap() {
    return computeActionCostMap(this.cost);
  }

  /**
   * Convert this Action's current cost schema into generic activation requirements. Future
   * resolvers should prefer this over directly spending fixed Actor resource ids.
   * @returns {{allOf: object[]}}
   */
  getActivationCost() {
    const definition = this.getActionDefinition({validate: false});
    if ( definition.ok && !definition.migrated ) return actionDefinitionActivationCost(definition.definition);
    return computeActivationCost(this.cost);
  }

  /**
   * Translate this Foundry Action DataModel into WildPath's pure ActionDefinition contract.
   * @param {object} [options]
   * @returns {object}
   */
  getActionDefinition(options={}) {
    const item = this.parent ?? {
      id: this.id ?? null,
      uuid: this.uuid ?? null,
      type: "action",
      name: this.name ?? null,
      system: this
    };
    return actionDefinitionFromItem(item, options);
  }
}
