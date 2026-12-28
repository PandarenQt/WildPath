import {ACTION_CHOICE_TYPES} from "../../module/helpers/action-configuration.mjs";
import {ECONOMY_CAPABILITIES} from "../../module/helpers/action-economy.mjs";
import {planStagedActionResolution} from "../../module/resolvers/action-pipeline-resolver.mjs";

/** An Actor's system with a whole turn's economy; `resources` replaces some of it. */
export const actorSystem = ({resources={}, pools=[]}={}) => ({
  resources: {action: {value: 1, max: 1}, bonus: {value: 1, max: 1}, reaction: {value: 1, max: 1}, movement: {value: 30, max: 30}, ...resources},
  pools
});
export const slotPools = () => [
  {id: "spell-slot.3", label: "3rd-level Spell Slot", value: 1, max: 1},
  {id: "spell-slot.4", label: "4th-level Spell Slot", value: 1, max: 1},
  {id: "spell-slot.5", label: "5th-level Spell Slot", value: 1, max: 1},
  {id: "sorcery-point", label: "Sorcery Point", value: 2, max: 2}
];
/** One with a 3rd, 4th and 5th level slot and two Sorcery Points. */
export const casterSystem = ({resources, pools=slotPools()}={}) => actorSystem({resources, pools});
/** One with a 1st, 2nd and 3rd level slot and a Sorcery Point. */
export const spellcastingActorSystem = () => actorSystem({pools: [
  {id: "spell-slot.1", label: "1st-level Slot", value: 1, max: 1},
  {id: "spell-slot.2", label: "2nd-level Slot", value: 1, max: 1},
  {id: "spell-slot.3", label: "3rd-level Slot", value: 1, max: 1},
  {id: "sorcery-point", label: "Sorcery Point", value: 1, max: 1}
]});
export const targetActorSystem = (value=20, max=20) => ({resources: {health: {value, max}}, pools: []});
export const actorDocument = (id, {system=actorSystem(), effects=[]}={}) => ({id, uuid: `Actor.${id}`, name: id, type: "character", system, effects});
export const target = (id, data={}) => ({id, actorId: `actor-${id}`, tokenId: `token-${id}`, disposition: "enemy", ...data});

export const actionItem = definition => ({id: definition.id, type: "action", name: definition.label, system: {definition}});
/** An Action Item that still holds the old cost numbers beside its definition. */
export const costedActionItem = definition => ({id: "item-action", uuid: "Item.item-action", type: "action", name: definition.label ?? "Action",
  system: {definition, cost: {action: 0, bonus: 0, reaction: 0, movement: 0, custom: []}}});
/** An Action with no definition, only the cost it reports: an Action unless given. */
export function legacyAction(cost={allOf: [{capability: ECONOMY_CAPABILITIES.ACTION, amount: 1}]}) {
  return {
    id: "strike",
    type: "action",
    name: "Strike",
    system: {
      tags: ["weapon-attack"],
      getActivationCost: () => cost
    }
  };
}
export const actionCost = () => ({allOf: [{capability: ECONOMY_CAPABILITIES.ACTION, amount: 1}]});

/** What the staged pipeline planned: its ActionResult, with the outcome's own ok, code and state. */
export function plan(options) {
  const {ok, code, state} = planStagedActionResolution(options);
  return {...state.results.actionResult, ok, code, state};
}

export const configurableDefinition = () => ({schemaVersion: 1, id: "action:focused-stance", label: "Focused Stance", costs: {allOf: []},
  configuration: [{id: "stance", type: ACTION_CHOICE_TYPES.BOOLEAN, label: "Stance", required: true}]});
/** Elemental Conversion: a Sorcery Point changes the "burst" component's damage to cold or lightning. */
export const conversionChoices = () => [
  {
    id: "enable-conversion",
    type: ACTION_CHOICE_TYPES.BOOLEAN,
    label: "Elemental Conversion",
    source: {type: "feature", slug: "elemental-conversion"},
    effects: [{type: "addCost", cost: {allOf: [{capability: "sorcery-point", amount: 1}]}}]
  },
  {
    id: "conversion-type",
    type: ACTION_CHOICE_TYPES.DAMAGE_TYPE,
    label: "Replacement Damage Type",
    required: true,
    dependsOn: {choiceId: "enable-conversion", equals: true},
    allowedDamageTypes: ["cold", "lightning"],
    source: {type: "feature", slug: "elemental-conversion"},
    effects: [{type: "replaceDamageType", componentIds: ["burst"], damageTypeChoiceId: "conversion-type"}]
  }
];
