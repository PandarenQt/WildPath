import {
  TEMPORARY_HIT_POINTS_ID,
  economyResourcesFromActorResources,
  normalizeActivationCost,
  resolvePaymentOptions,
  selectDefaultPaymentOption
} from "./action-economy.mjs";
import {computeActivationCost} from "./actions.mjs";
import {clamp} from "./resources.mjs";
import {slotTurnOf} from "./combat.mjs";
import {ENTITY_REF_KINDS, itemRef, normalizeEntityRef} from "./entity-refs.mjs";
import {unpaidRequiredChoice} from "./automation-events.mjs";
import {actionDefinitionActivationCost, actionDefinitionFromItem} from "./action-definitions.mjs";
import {actionTags} from "./rule-elements.mjs";
import {clonePlain, labelFromId, uniqueStrings} from "./values.mjs";
import {collectionContents} from "./collections.mjs";

export const UI_COMMAND_TYPES = Object.freeze({
  USE_ACTION: "action.use",
  SELECT_ACTION: "action.select"
});

export const ACTION_BAR_ENTRY_STATES = Object.freeze({
  READY: "ready",
  SELECTED: "selected",
  UNAVAILABLE: "unavailable"
});

/* -------------------------------------------- */

export function createActionBarViewModel({
  actor=null,
  actorRef=null,
  actorSystem=null,
  actions=null,
  policies={},
  selectedActionRef=null,
  selectedActionId=null
}={}) {
  const sourceRef = normalizeEntityRef(actorRef)
    ?? normalizeEntityRef(actor, {kind: ENTITY_REF_KINDS.ACTOR});
  const system = actorSystem ?? actor?.system ?? {};
  const resources = economyResourcesFromActorResources(system, slotTurnOf(actor));
  // Its Temporary Hit Points show with its Hit Points.
  const resourceViews = resources.filter(({id}) => id !== TEMPORARY_HIT_POINTS_ID).map(resource => createEconomyResourceView(resource,
    {cap: system.resourceCaps?.[resource.source?.slug]}));
  const selectedRef = selectedActionRef ? normalizeActionRef({ref: selectedActionRef}) : null;
  const actionInputs = (actions ?? collectionContents(actor?.items)).filter(isActionBarAction);
  const actionViews = actionInputs.map(action => createActionBarEntry({
    action,
    actorRef: sourceRef,
    resources,
    policies,
    selectedActionRef: selectedRef,
    selectedActionId
  }));

  return {
    actorRef: sourceRef,
    actorName: actor?.name ?? null,
    resources: resourceViews,
    actions: actionViews,
    groups: groupActionEntries(actionViews, resourceViews),
    summary: {
      actionCount: actionViews.length,
      readyCount: actionViews.filter(action => action.enabled).length,
      unavailableCount: actionViews.filter(action => !action.enabled).length,
      depletedResourceCount: resourceViews.filter(resource => resource.depleted).length
    }
  };
}

/* -------------------------------------------- */

/**
 * One resource as the UI shows it. `cap` is the creature's ResourceCap ceiling on it (`actorSystem.resourceCaps`), if
 * any: a resource the cap holds down (Incapacitated's Action at 0) is `capped`, and empty means unavailable. The
 * maximum here is already capped, so a cap above it (40 feet on a Speed of 30) limits nothing.
 */
export function createEconomyResourceView(resource, {cap}={}) {
  const maximum = Math.max(Number(resource.maximum ?? resource.max ?? 0) || 0, 0);
  const current = clamp(Number(resource.current ?? resource.value ?? 0) || 0, 0, maximum);
  // shortcut: a cap exactly equal to the natural maximum also reads as capped; keep the uncapped maximum if that matters.
  const capped = Number.isFinite(cap) && (maximum >= cap);
  return {
    id: String(resource.id),
    category: resource.category ?? resource.id,
    label: resource.metadata?.label ?? labelFromId(resource.category ?? resource.id),
    current,
    maximum,
    unit: resource.unit ?? "uses",
    depleted: current <= 0 && (maximum > 0 || capped),
    capped,
    full: maximum > 0 && current >= maximum,
    ratio: maximum > 0 ? current / maximum : 0,
    paymentCapabilities: uniqueStrings(resource.paymentCapabilities ?? []),
    refreshEvents: uniqueStrings((resource.refreshPolicies ?? []).map(policy => policy.event ?? policy)),
    source: resource.source ? clonePlain(resource.source) : null
  };
}

/* -------------------------------------------- */

function createActionBarEntry({
  action,
  actorRef,
  resources,
  policies,
  selectedActionRef=null,
  selectedActionId=null
}) {
  const ref = normalizeActionRef(action);
  // Its definition as the authority builds it from its Item (a Mystic Arcanum's option, Extra Attack's pool): built once
  // for its cost, tags and other ways to pay, since building it is most of an entry's work.
  const read = (typeof action?.system?.getActionDefinition === "function") ? action.system.getActionDefinition() : null;
  const definition = action?.system?.definition ? (read ?? actionDefinitionFromItem(action)).definition : (action?.definition ?? null);
  const activationCost = (read?.ok && !read.migrated) ? actionDefinitionActivationCost(read.definition) : actionActivationCost(action);
  const cost = summarizeActivationCost(activationCost);
  const actionData = {
    id: action?.id ?? action?.uuid ?? ref,
    ref,
    type: action?.type ?? "action",
    name: action?.name ?? null,
    tags: uniqueStrings(action?.tags ?? action?.system?.tags ?? [])
  };
  // Paid as the authority pays it: by the tags a Forbid tests (`attack`, `id:common:dash`), which a limited extra
  // Action's predicate reads (Haste's Dash once the creature's own Action is spent).
  const paying = definition ? {...actionData, tags: actionTags(definition)} : actionData;
  const discovery = resolvePaymentOptions({cost: activationCost, resources, action: paying, policies});
  const defaultPayment = selectDefaultPaymentOption(discovery.options);
  const selected = Boolean((selectedActionRef && selectedActionRef === ref)
    || (selectedActionId != null && String(selectedActionId) === String(actionData.id)));
  // An option of its own paying another way (Quickened Spell: its Action as a Bonus Action) keeps it usable.
  const payable = (discovery.status === "available") || costAlternatives(read?.definition, activationCost)
    .some(alternative => resolvePaymentOptions({cost: alternative, resources, action: paying, policies}).status === "available");
  // Nor while a required resource choice (its spell slot) can't be paid: no slot left.
  const unpaid = payable ? unpaidRequiredChoice(definition, resources, policies) : null;
  const enabled = payable && !unpaid;

  return {
    id: actionData.id == null ? null : String(actionData.id),
    ref,
    label: action?.name ?? action?.label ?? ref ?? "Action",
    img: action?.img ?? action?.icon ?? null,
    type: actionData.type,
    // A readied Action stays where it was: it costs the Reaction, but nothing offers it as one.
    group: definition?.tags?.includes("readied") ? "action" : (primaryCostCapability(cost) ?? actionData.type),
    tags: actionData.tags,
    enabled,
    selected,
    state: !enabled
      ? ACTION_BAR_ENTRY_STATES.UNAVAILABLE
      : selected ? ACTION_BAR_ENTRY_STATES.SELECTED : ACTION_BAR_ENTRY_STATES.READY,
    disabledCode: enabled ? null : (unpaid?.code ?? discovery.code),
    cost,
    payment: {
      status: discovery.status,
      code: discovery.code,
      defaultOptionId: defaultPayment?.id ?? null,
      options: discovery.options.map(summarizePaymentOption),
      failures: [...discovery.failures, ...(unpaid?.failures ?? [])].map(summarizePaymentFailure),
      // The required choice nothing can pay (Fireball's "Spell slot"), for a refusal to name.
      unpaidChoice: unpaid?.choiceLabel ?? null,
      // Why what would pay doesn't, when its definition says (a Loading weapon's Extra Attack).
      unpaidReason: definition?.metadata?.unpaidReason ?? null
    },
    command: enabled ? {
      type: UI_COMMAND_TYPES.USE_ACTION,
      actorRef,
      actionRef: ref,
      actionId: actionData.id == null ? null : String(actionData.id),
      selectedPaymentOptionId: defaultPayment?.id ?? null
    } : null,
    previewCommand: {
      type: UI_COMMAND_TYPES.SELECT_ACTION,
      actorRef,
      actionRef: ref,
      actionId: actionData.id == null ? null : String(actionData.id)
    },
    metadata: clonePlain(action?.metadata ?? {})
  };
}

function normalizeActionRef(action) {
  if ( typeof action === "string" ) return normalizeEntityRef(action);
  return normalizeEntityRef(action?.ref)
    ?? (action?.uuid ? normalizeEntityRef({uuid: action.uuid}) : null)
    ?? (action?.id ? itemRef(action.id) : null);
}

/** Its activation cost as each `replace-cost` effect of its configuration's options would make it. */
function costAlternatives(definition, cost) {
  // A resource choice's branch paying another way too (a slot option's pool: a Tome's Bonus Action cast).
  const swaps = (definition?.configuration ?? []).flatMap(choice => [...(choice?.options ?? []).flatMap(option => option?.effects ?? []),
    ...Object.values(choice?.effectsByResourceId ?? {}).flat()])
    .filter(effect => effect?.type === "replace-cost");
  const swap = (branch, {from, to}) => branch.map(entry => ((entry?.capability === from) ? {...entry, capability: to} : entry));
  return swaps.map(effect => (cost?.anyOf ? {anyOf: cost.anyOf.map(branch => swap(branch, effect))} : {allOf: swap(cost?.allOf ?? [], effect)}));
}

function actionActivationCost(action) {
  if ( typeof action?.system?.getActivationCost === "function" ) {
    return clonePlain(action.system.getActivationCost());
  }
  if ( isActivationCost(action?.activationCost) ) return clonePlain(action.activationCost);
  if ( isActivationCost(action?.system?.activationCost) ) return clonePlain(action.system.activationCost);
  if ( isActivationCost(action?.cost) ) return clonePlain(action.cost);
  return computeActivationCost(action?.system?.cost ?? action?.cost ?? {});
}

function summarizeActivationCost(cost) {
  const normalized = normalizeActivationCost(cost);
  const branches = normalized.anyOf ?? [normalized.allOf ?? []];
  return {
    branches: branches.map(branch => branch.map(requirement => ({
      capability: requirement.capability,
      amount: requirement.amount,
      unit: requirement.unit ?? null
    }))),
    isFree: branches.every(branch => branch.length === 0)
  };
}

function summarizePaymentOption(option) {
  return {
    id: option.id,
    resources: (option.resources ?? []).map(payment => ({
      resourceId: payment.resourceId,
      capability: payment.capability,
      amount: payment.amount,
      mode: payment.mode,
      alternativeFor: payment.alternativeFor ?? null,
      policy: payment.policy ?? null
    })),
    trace: clonePlain(option.trace ?? [])
  };
}

function summarizePaymentFailure(failure) {
  return {
    resourceId: failure.resourceId ?? failure.resource?.id ?? null,
    capability: failure.capability ?? failure.requirement?.capability ?? null,
    amount: failure.requirement?.amount ?? null,
    code: failure.code ?? null,
    reason: failure.reason ?? null
  };
}

const GROUP_ORDER = ["action", "bonus-action", "reaction", "free"];

/** The Actions by cost, each group in the same place for every creature; other costs, named as their pool is, follow in the creature's own order. */
function groupActionEntries(actions, resources) {
  const groups = new Map();
  for ( const action of actions ) {
    const group = action.group ?? "other";
    const entry = groups.get(group) ?? {id: group, label: resources.find(({id}) => id === group)?.label ?? labelFromId(group), actions: []};
    entry.actions.push(action.ref);
    groups.set(group, entry);
  }
  const place = ({id}) => (GROUP_ORDER.includes(id) ? GROUP_ORDER.indexOf(id) : GROUP_ORDER.length);
  return [...groups.values()].sort((a, b) => place(a) - place(b));
}

/** What an Action is listed under: its Action, Bonus Action or Reaction, before a pool that may pay instead (Extra Attack's). */
function primaryCostCapability(cost) {
  const paid = cost.branches.flat().map(requirement => requirement.capability);
  return paid.find(id => GROUP_ORDER.includes(id)) ?? paid[0] ?? "free";
}

function isActivationCost(cost) {
  return Array.isArray(cost) || !!cost?.allOf || !!cost?.anyOf || !!cost?.requirements;
}

/* -------------------------------------------- */

function isActionBarAction(action) {
  if ( typeof action === "string" ) return true;
  return action?.type === "action"
    || !!action?.activationCost
    || !!action?.cost
    || !!action?.system?.activationCost
    || !!action?.system?.cost
    || typeof action?.system?.getActivationCost === "function";
}
