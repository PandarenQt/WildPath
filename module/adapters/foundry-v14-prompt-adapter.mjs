import {startsConcentration} from "../helpers/action-definitions.mjs";
import {ACTION_CHOICE_TYPES, createResolvedActionPreview, discoverActionConfigurationChoices, spentSlotLevel} from "../helpers/action-configuration.mjs";
import {RESOLUTION_REQUEST_TYPES} from "../helpers/resolution-state.mjs";
import {damageTypeLabel} from "../helpers/damage-type-label.mjs";
import {PACT_SLOT_POOL} from "../helpers/spellcasting.mjs";
import {pickLabel} from "../helpers/combat-statistics.mjs";
import {finiteNumber} from "../helpers/values.mjs";
import {firstTableRows, wordedFormula} from "../helpers/action-definition-summary.mjs";
import {formatFormula} from "../helpers/formula.mjs";
import {amountRanges, rangesText} from "../helpers/amount-ranges.mjs";
import {refusalMessage} from "../helpers/refusal-messages.mjs";
import {signed} from "../helpers/breakdowns.mjs";
import {evaluateValueExpression, selectTableRows} from "../helpers/value-expressions.mjs";
import {reactionChoiceValueFromForm} from "./foundry-v14-reaction-choice-adapter.mjs";
import {
  PROMPT_CONTROL_TYPES,
  clonePromptData,
  createPromptViewModel
} from "../helpers/prompt-view-models.mjs";
import {
  CHOICE_COORDINATOR_CODES,
  PROMPT_PORT_OUTCOMES
} from "../resolvers/choice-coordinator.mjs";
import {outcomeEnds} from "../resolvers/action-pipeline-resolver.mjs";
import {MULTIPLAYER_AUTHORITY_CODES} from "../helpers/multiplayer-authority.mjs";
import {rollReasonText} from "../helpers/roll-details.mjs";
import {rollFlavor} from "./foundry-v14-chat-card-adapter.mjs";

/** Prompts open on this client, by resolution and request, so one the GM took over can be withdrawn. */
const openPrompts = new Map();
const promptKey = (resolutionId, requestId) => `${resolutionId ?? ""}|${requestId ?? ""}`;

/** Close this client's open prompt for a request (the GM answered it instead); its answer is then a cancel. */
export function closeFoundryPrompt({resolutionId=null, requestId=null}={}) {
  const dialog = openPrompts.get(promptKey(resolutionId, requestId));
  if ( !dialog ) return false;
  void dialog.close?.();
  return true;
}

/**
 * One of several open prompts closed: the one now on top takes the focus, as when it opened. Foundry leaves it nowhere,
 * and the next die typed would go to the canvas and use a hotbar macro.
 */
function focusOpenPrompt(closed) {
  [...openPrompts.values()].filter(dialog => dialog !== closed).at(-1)?.element?.querySelector?.("[autofocus]")?.focus();
}

/** Users whose WildPath client announced it is listening (CLIENT_READY) and has not disconnected since. */
const readyUsers = new Set();

/** The pass-back button of an open prompt, on or off as its Player's client is ready. */
function applyPassBack(dialog) {
  const button = dialog.options?.buttons?.passBack;
  if ( !button ) return;
  button.disabled = !readyUsers.has(button.userId);
  dialog.element?.querySelector?.('button[data-action="passBack"]')?.toggleAttribute("disabled", button.disabled);
}

/**
 * A Player's client is ready (or they left): the GM's open prompts for requests released from them can pass them back,
 * or not. Ready is the client's own CLIENT_READY, not Foundry's connect, which comes before its socket listens.
 */
export function setPassBackAvailable(userId, available) {
  if ( available ) readyUsers.add(userId);
  else readyUsers.delete(userId);
  for ( const dialog of openPrompts.values() ) if ( dialog.options?.buttons?.passBack?.userId === userId ) applyPassBack(dialog);
}

/** A request the GM answers because its Player left (`passBackUserId`): a button to give it back, live once they are ready. */
function passBackButton(context) {
  const user = context.passBackUserId ? (context.users ?? []).find(entry => entry.id === context.passBackUserId) : null;
  if ( !user ) return null;
  return {action: "passBack", type: "button", icon: "fa-solid fa-share", userId: user.id, disabled: !readyUsers.has(user.id),
    label: localize("WILDPATH.PROMPT.PassBack", {name: user.label})};
}

/** Whether an option leaves things as they are: declining a reaction, or a d20 offer's "keep" (the resolver's own option). */
const declines = option => (option.value?.decision === "decline") || (option.value === "keep");

/**
 * The options of a reaction, or of an offer around a d20 (one that may be kept as it is), as the dialog's own buttons, so one
 * click answers: each with what it costs. Declining has the focus, so a stray Enter spends nothing, and comes first, so Tab
 * reaches the others; the style shows it below them. A reaction cast with one of several slots has one button, with the
 * first of them, and its other slots by level beside it (`slot`, slotRows), as a spell has on the action bar. Each answers
 * as the form's field would. Null for any other request.
 */
function optionButtons(viewModel) {
  const control = viewModel.controls[0];
  if ( !control?.options.length ) return null;
  const reaction = viewModel.requestType === RESOLUTION_REQUEST_TYPES.REACTION_CHOICE;
  if ( !reaction && !((viewModel.requestType === RESOLUTION_REQUEST_TYPES.CHOICE) && (viewModel.controls.length === 1)
    && (control.type === PROMPT_CONTROL_TYPES.SELECT_ONE) && control.options.some(declines)) ) return null;
  const pools = option => globalThis.game?.actors?.get(option.metadata?.reactor?.actorId)?.system?.pools ?? [];
  const slotText = ({resourceId, label, labelData}) => slotCost(resourceId) ?? localize(label, labelData);
  const cost = option => [...option.resources.map(({resourceId, amount}) => {
    const label = globalThis.CONFIG?.WILDPATH?.ECONOMY_RESOURCES?.[resourceId]?.label
      ?? slotCost(resourceId) ?? pools(option).find(pool => pool.id === resourceId)?.label;
    return label ? `${localize(label)}${amount > 1 ? ` ×${amount}` : ""}` : null;
  }), option.metadata?.slot ? slotText(option.metadata.slot) : null]
    // A pool named as its feature says nothing more (Paladin's Smite).
    .filter(paid => paid && (paid !== option.label)).join(", ");
  const text = option => {
    const spent = cost(option);
    return spent ? localize("WILDPATH.PROMPT.OptionCost", {name: option.label, cost: spent}) : option.label;
  };
  const cast = new Set();
  return [...control.options.filter(declines), ...control.options.filter(option => !declines(option))].map((option, index) => {
    const {slot} = option.metadata ?? {};
    const beside = Boolean(slot) && cast.has(option.value?.candidateId);
    if ( slot ) cast.add(option.value?.candidateId);
    return {action: `option-${index}`, icon: null, default: declines(option), class: declines(option) ? "decline" : beside ? "slot" : "",
      ...(beside ? {label: slotLevelOf(slot.resourceId) ?? slotText(slot), tooltip: text(option)} : {label: text(option)}),
      callback: () => ({[`choice:${control.choiceId ?? control.id}`]: option.id})};
  });
}

/** Put each reaction's slot buttons on one line with its own, which the dialog draws as one flat list. */
function slotRows(root) {
  for ( const main of root?.querySelectorAll?.(".form-footer > button:not(.slot):has(+ .slot)") ?? [] ) {
    const row = root.ownerDocument.createElement("div");
    row.className = "slot-row";
    main.before(row);
    row.append(main);
    while ( row.nextElementSibling?.matches(".slot") ) row.append(row.nextElementSibling);
  }
}

/**
 * Whose reaction it is, for a user with several creatures: a prompt offers one creature's reactions (`nextOfferGroup`). One
 * of which none costs a Reaction (Divine Smite, a Bonus Action on its own hit) asks for its choice instead.
 */
function reactionTitle(viewModel) {
  const reactor = viewModel.controls[0]?.options.find(option => option.metadata?.reactor)?.metadata.reactor;
  const name = globalThis.canvas?.scene?.tokens?.get(reactor?.tokenId)?.name ?? globalThis.game?.actors?.get(reactor?.actorId)?.name;
  const reacts = viewModel.controls[0]?.options.some(option => option.resources.some(({resourceId}) => resourceId === "economy.reaction"));
  return name ? localize(`WILDPATH.PROMPT.Title.${reacts ? "ReactionOf" : "ChoiceOf"}`, {name}) : viewModel.title;
}

export function createFoundryV14PromptAdapter({
  id="foundry-v14-prompt",
  label="Foundry V14 Prompt Adapter",
  DialogV2=null,
  dialogOptions={},
  placeAim=null
}={}) {
  return {
    id,
    type: "foundry-v14",
    label,
    canHandle(request, context={}) {
      return !!resolveDialogV2({DialogV2, context}) && canAnswerLocally(request, context);
    },
    async request(request, context={}) {
      const Dialog = resolveDialogV2({DialogV2, context});
      if ( !Dialog?.input ) return promptFailure({
        id,
        request,
        code: CHOICE_COORDINATOR_CODES.NO_PROMPT_PORT_AVAILABLE,
        reason: "Foundry DialogV2.input is not available."
      });
      if ( !canAnswerLocally(request, context) ) return promptFailure({
        id,
        request,
        status: PROMPT_PORT_OUTCOMES.UNHANDLED,
        code: CHOICE_COORDINATOR_CODES.REMOTE_AUTHORITY_REQUIRED,
        reason: "Prompt authority is not local to this Foundry client."
      });

      const viewModel = createPromptViewModel(request, context);
      const shown = localizeViewModel(viewModel);
      const key = promptKey(request.resolutionId, request.id);
      const passBack = passBackButton(context);
      const buttons = optionButtons(shown);
      const reaction = request.type === RESOLUTION_REQUEST_TYPES.REACTION_CHOICE;
      const response = await Dialog.input({classes: ["wildpath", "themed", "theme-light", ...(buttons ? ["reaction-prompt"] : [])],
        // Its button from the live state: a Player ready between building it and this render still counts.
        render: (_event, dialog) => { openPrompts.set(key, dialog); applyPassBack(dialog); limitTicks(dialog.element); slotRows(dialog.element); },
        close: (_event, dialog) => focusOpenPrompt(dialog),
        buttons: [...(buttons?.slice(1) ?? []), ...(passBack ? [passBack] : [])],
        window: {
          title: (reaction && buttons) ? reactionTitle(shown) : shown.title
        },
        content: renderPromptContent(shown, {asButtons: buttons !== null}),
        // DialogV2.input puts its ok button first: declining.
        ok: buttons?.[0] ?? {
          label: localize("WILDPATH.PROMPT.Confirm")
        },
        rejectClose: false,
        modal: true,
        ...dialogOptions,
        ...(context.dialogOptions ?? {})
      }).finally(() => openPrompts.delete(key));
      if ( passBack && (response === passBack.action) ) return promptFailure({id, request,
        code: MULTIPLAYER_AUTHORITY_CODES.REQUEST_PASSED_BACK, reason: "Passed back to its Player."});
      if ( response == null ) return {
        ok: false,
        status: PROMPT_PORT_OUTCOMES.CANCELLED,
        code: CHOICE_COORDINATOR_CODES.PROMPT_CANCELLED,
        reason: "Prompt was cancelled.",
        requestId: request.id,
        resolutionId: request.resolutionId,
        type: request.type,
        responseType: request.expectedResponseType,
        metadata: {adapterId: id}
      };
      return {
        ok: true,
        status: PROMPT_PORT_OUTCOMES.RESPONSE,
        code: CHOICE_COORDINATOR_CODES.OK,
        requestId: request.id,
        resolutionId: request.resolutionId,
        type: request.type,
        responseType: request.expectedResponseType,
        value: await aimedValue(request, valueFromDialogResponse(viewModel, response), placeAim),
        metadata: {
          adapterId: id
        }
      };
    },
    /**
     * Several saves this client rolls for one Action (the GM's monsters), in one window: a row per creature with its
     * formula. Each row's value is what was typed, or null when left empty (rolled for them). Null when closed.
     */
    async requestBatch(requests, context={}) {
      const Dialog = resolveDialogV2({DialogV2, context});
      if ( !Dialog?.input ) return null;
      const rows = requests.map(request => {
        const viewModel = createPromptViewModel(request, context);
        return {request, viewModel, control: localizeViewModel(viewModel).controls[0] ?? {}};
      });
      // Open under each save's key, so a GM's cancel of the Action closes it as it closes a single prompt.
      const keys = requests.map(request => promptKey(request.resolutionId, request.id));
      const response = await Dialog.input({classes: ["wildpath", "themed", "theme-light"],
        render: (_event, dialog) => { for ( const key of keys ) openPrompts.set(key, dialog); },
        close: (_event, dialog) => focusOpenPrompt(dialog),
        window: {title: batchTitle(rows)},
        content: renderBatchContent(rows),
        ok: {label: localize("WILDPATH.PROMPT.Batch.RollRest")},
        rejectClose: false,
        modal: true,
        ...dialogOptions,
        ...(context.dialogOptions ?? {})
      }).finally(() => { for ( const key of keys ) openPrompts.delete(key); });
      if ( response == null ) return null;
      return rows.map(({viewModel}, index) => {
        const typed = Object.fromEntries(["natural", "total"].map(name => [name, formValue(response, `${name}-${index}`)])
          .filter(([, value]) => (value != null) && (value !== "")));
        return Object.keys(typed).length ? rollValueFromForm(viewModel, typed) : null;
      });
    }
  };
}

/** "Agility saving throws against Fireball" when every row's save is that one, else "Saving throws"; checks in their place by their name. */
function batchTitle(rows) {
  const {ability, cause} = rows[0]?.viewModel.titleData ?? {};
  if ( rows.every(({viewModel}) => viewModel.titleData?.check) ) return localize("WILDPATH.PROMPT.Batch.Checks");
  return (ability && cause && rows.every(({viewModel}) => viewModel.titleData?.ability === ability))
    ? localize("WILDPATH.PROMPT.Batch.TitleAgainst", {ability, cause}) : localize("WILDPATH.PROMPT.Batch.Title");
}

/** The batch window: a hint, then one row per save, its creature and formula, with the die (and total) to type. */
function renderBatchContent(rows) {
  const bounds = (min, max) => `${min == null ? "" : ` min="${escapeHtml(min)}"`}${max == null ? "" : ` max="${escapeHtml(max)}"`}`;
  const row = ({request, control}, index) => {
    const target = request.payload?.targets?.[0] ?? {};
    const who = target.name ?? target.target?.name ?? localize("WILDPATH.PROMPT.TargetNumber", {number: index + 1});
    const name = control.type === PROMPT_CONTROL_TYPES.ROLL_NATURAL ? "natural" : "total";
    const total = control.total ? `<input name="total-${index}" type="number" step="1"${bounds(control.total.min, control.total.max)}
      aria-label="${escapeHtml(control.total.label)}" placeholder="${escapeHtml(control.total.label)}">` : "";
    return `
      <div class="form-group">
        <label for="wildpath-batch-${index}">${escapeHtml(who)}</label>
        <div class="form-fields">
          <input id="wildpath-batch-${index}" name="${name}-${index}" type="number" step="1"${bounds(control.min, control.max)}>${total}
        </div>
        <p class="hint">${escapeHtml(control.label)}</p>
      </div>`;
  };
  return `
    <section class="wildpath-prompt wildpath-batch-saves">
      <p class="hint">${escapeHtml(localize("WILDPATH.PROMPT.Batch.Hint"))}</p>
      ${rows.map(row).join("")}
    </section>
  `;
}

/* -------------------------------------------- */

/**
 * Ask the user for an Action's choices before it is used (a spell slot, a damage type), with a live preview of what
 * the choices make: what it spends, its damage dice and its save. The same controls as the authority's own
 * configuration prompt, so the answer is the same `{choices}`; the authority still checks everything. Choices another
 * answer opens (`dependsOn`, a `predicate`) are asked next, in a dialog of their own, and an answer to one it closed goes.
 * `concentration`: the spell its creature concentrates on now, which the preview says this one would end. `numbers(definition,
 * slotLevel)`: its user's own (actionNumbers), `outcomes(definition, slotLevel)`: what it would do to each target, `{text, warning}` lines.
 * @returns {Promise<object|null|undefined>} the choices, null when cancelled, undefined when the Action asks nothing.
 */
export async function promptActionConfiguration({definition, actorSystem, name=null, concentration=null, numbers=null, outcomes=null, DialogV2=null}={}) {
  // A follow-up's cast level is the authority's to answer (`fromCast`), never asked.
  definition = {...definition, configuration: (definition?.configuration ?? []).filter(choice => !choice?.fromCast)};
  const Dialog = resolveDialogV2({DialogV2, context: {}});
  const asked = new Set();
  let answered;
  while ( true ) {
    const discovery = discoverActionConfigurationChoices({definition, actorSystem, choices: answered ?? {}});
    if ( !discovery.ok ) return answered;
    const open = new Set(discovery.requests.map(request => request.id));
    if ( answered ) answered = Object.fromEntries(Object.entries(answered).filter(([id]) => open.has(id)));
    const requests = discovery.requests.filter(request => !asked.has(request.id));
    if ( !requests.length || !Dialog?.input ) return answered;
    for ( const {id} of requests ) asked.add(id);
    // Nothing to decide and nothing spent (a readied Fireball's slot, paid as it was readied): no dialog.
    if ( requests.every(freeOnly) && !(concentration && startsConcentration(definition)) ) {
      answered = {...answered, ...Object.fromEntries(requests.map(({id, options}) => [id, {paymentOptionId: options[0].id}]))};
      continue;
    }
    const choices = await askChoices({definition, actorSystem, name, concentration, numbers, outcomes, requests, answered: answered ?? {}, Dialog});
    if ( !choices ) return null;
    answered = {...answered, ...choices};
  }
}

/** Whether a payment choice has one option, which spends nothing; a Ritual is still asked, as it takes longer (`freeCastAs`). */
const freeOnly = ({type, options=[]}) => (type === ACTION_CHOICE_TYPES.RESOURCE) && (options.length === 1) && !options[0].resources?.length
  && !options[0].metadata?.freeCastAs;

/** One dialog of an Action's choices (`requests`), its preview made with those already `answered`; null when cancelled. */
async function askChoices({definition, actorSystem, name, concentration, numbers, outcomes, requests, answered, Dialog}) {
  const viewModel = createPromptViewModel({id: "configuration", resolutionId: "use", type: RESOLUTION_REQUEST_TYPES.ACTION_CONFIGURATION,
    payload: {requests}});
  const shown = localizeViewModel(viewModel);
  const FormData = globalThis.foundry?.applications?.ux?.FormDataExtended;
  const refresh = form => {
    const box = form?.querySelector(".wildpath-configuration-preview");
    if ( !box || !FormData ) return;
    const choices = {...answered, ...actionConfigurationChoicesFromForm(viewModel, new FormData(form).object)};
    box.innerHTML = renderConfigurationPreview({definition, actorSystem, choices, concentration, numbers, outcomes});
  };
  const response = await Dialog.input({classes: ["wildpath", "themed", "theme-light"],
    window: {title: localize("WILDPATH.PROMPT.Configure.Title", {name: name ?? definition.label ?? ""})},
    content: `${renderPromptContent(shown)}<section class="wildpath-configuration-preview" aria-live="polite"></section>`,
    ok: {label: localize("WILDPATH.PROMPT.Confirm")},
    render: (_event, dialog) => {
      const form = dialog.element?.querySelector("form") ?? dialog.form ?? null;
      form?.addEventListener("change", event => {
        const changed = String(event?.target?.name ?? "").replace(/^choice:/, "");
        const choices = FormData ? {...answered, ...actionConfigurationChoicesFromForm(viewModel, new FormData(form).object)} : {};
        for ( const [id, option] of Object.entries(fittingSlots({definition, actorSystem, choices, changed, requests})) ) {
          const select = form.elements?.namedItem?.(`choice:${id}`);
          if ( select ) select.value = option;
        }
        refresh(form);
      });
      refresh(form);
      limitTicks(dialog.element);
    },
    rejectClose: false,
    modal: true
  });
  return response == null ? null : actionConfigurationChoicesFromForm(viewModel, response);
}

/**
 * A slot for an answer that needs another one (a level 3 spell to hold, chosen beside a level 1 slot): the first option of
 * a slot choice that makes refused `choices` usable, `{choiceId: optionId}`; none when they are usable, for the choice just
 * `changed` (a slot its user picks is theirs), or when no slot fits.
 */
export function fittingSlots({definition, actorSystem, choices, changed, requests}) {
  if ( configuredAction({definition, actorSystem, choices}) ) return {};
  for ( const {id, type, options=[]} of requests ) {
    if ( (type !== ACTION_CHOICE_TYPES.RESOURCE) || (id === changed) ) continue;
    const fits = options.find(option => configuredAction({definition, actorSystem, choices: {...choices, [id]: {paymentOptionId: option.id}}}));
    if ( fits ) return {[id]: fits.id};
  }
  return {};
}

/** What the chosen configuration makes, in a few plain lines, or why it can't be used. */
export function renderConfigurationPreview({definition, actorSystem, choices, concentration=null, numbers=null, outcomes=null}) {
  const configured = configuredAction({definition, actorSystem, choices});
  if ( !configured ) {
    const {code, errors} = createResolvedActionPreview({definition, actorSystem, choices});
    return `<p class="notes">${escapeHtml(refusalMessage({code, reason: errors[0]?.reason}))}</p>`;
  }
  const {definition: chosen, slotLevel} = configured;
  return `<dl>${previewLines({...configured, numbers: numbers?.(chosen, slotLevel) ?? {}}).map(([label, text]) => `<dt>${escapeHtml(label)}</dt><dd>${escapeHtml(text)}</dd>`).join("")}</dl>${
    (concentration && startsConcentration(configured.definition)) ? `<p>${escapeHtml(localize("WILDPATH.CONCENTRATION.Ends", {name: concentration}))}</p>` : ""}${
    (outcomes?.(chosen, slotLevel) ?? []).map(({text, warning}) => `<p>${warning ? `<strong>${escapeHtml(text)}</strong>` : escapeHtml(text)}</p>`).join("")}`;
}

/** An answer to each of the Action's choices not already in `choices`, its first option (the lowest slot it can pay), those one opens included. */
function firstChoices({definition, actorSystem, choices={}}) {
  // Each round answers what the last opened; one that asks nothing new ends it.
  for (;;) {
    const {ok, requests} = discoverActionConfigurationChoices({definition, actorSystem, choices});
    const open = ok ? requests.filter(request => !(request.id in choices)) : [];
    if ( !open.length ) return choices;
    choices = {...choices, ...Object.fromEntries(open.map(request => {
      const first = request.options?.[0];
      switch ( request.type ) {
        case ACTION_CHOICE_TYPES.BOOLEAN: return [request.id, false];
        case ACTION_CHOICE_TYPES.NUMBER: return [request.id, request.min ?? 0];
        case ACTION_CHOICE_TYPES.SELECT_MANY: return [request.id, {values: (request.options ?? []).slice(0, Number(request.min) || 0).map(option => option.id)}];
        case ACTION_CHOICE_TYPES.RESOURCE: return [request.id, {paymentOptionId: first?.paymentOptionId ?? first?.id}];
        case ACTION_CHOICE_TYPES.DAMAGE_TYPE: return [request.id, {damageType: first?.id}];
        default: return [request.id, {optionId: first?.id}];
      }
    }))};
  }
}

/**
 * What an Action does, as the bar's tooltip says it: [label, text] lines, its choices at their first options. One that
 * can't be paid now (no slot left) is read as it is written, its slot's extra dice left out. `numbers` are its user's own
 * (actionNumbers), which a definition does not hold, or a function giving them for the level of the slot its spell spends (null for none).
 */
export function actionLines({definition, actorSystem, numbers={}, choices={}}) {
  definition = askedOnly(definition);
  const numbersAt = level => ((typeof numbers === "function") ? numbers(level) : numbers);
  const configured = firstConfigured({definition, actorSystem, choices});
  return configured ? previewLines({...configured, numbers: numbersAt(configured.slotLevel)})
    : writtenLines({definition, actorSystem, numbers: numbersAt(null)});
}

const askedOnly = definition => ({...definition, configuration: (definition?.configuration ?? []).filter(choice => !choice?.fromCast)});

/** An Action as actionLines reads it, its choices at their first options but those in `choices`: `{definition, slotLevel}`, or null when it can't be paid. */
export function firstConfigured({definition, actorSystem, choices={}}) {
  definition = askedOnly(definition);
  return configuredAction({definition, actorSystem, choices: firstChoices({definition, actorSystem, choices})});
}

const writtenLines = ({definition, ...rest}) => previewLines({definition, ...rest, preview: {...definition,
  damageExpressions: (definition.damage ?? []).map(({id, expression}) => ({componentId: id, expression})),
  damageTypes: (definition.damage ?? []).map(({id, damageType}) => ({componentId: id, damageType})),
  healing: {components: definition.healing ?? []}, costs: null}});

/**
 * An Action as `choices` configure it, for previewLines; null when they can't be used. Its definition is the configured one:
 * a higher slot may change how long it lasts and end its Concentration (Bestow Curse at level 5).
 */
function configuredAction({definition, actorSystem, choices}) {
  const result = createResolvedActionPreview({definition, actorSystem, choices});
  return result.ok ? {definition: result.configuration?.effectiveDefinition ?? definition, actorSystem, preview: result.preview ?? {},
    slotLevel: spentSlotLevel(result.configuration)} : null;
}

/** "150/600 ft.", "Touch"; null for an Action on its user, or with a range its text gives. */
function rangeText(range) {
  if ( (range?.type === "touch") && !(range.distance?.value > 5) ) return localize("WILDPATH.PROMPT.Configure.Range.touch");
  const near = range?.normal?.value ?? range?.distance?.value;
  if ( !Number.isFinite(near) ) return null;
  return localize("WILDPATH.PROMPT.Configure.Range.feet", {feet: Number.isFinite(range.long?.value) ? `${near}/${range.long.value}` : near});
}

const SECONDS = {second: 1, turn: 6, round: 6, minute: 60, hour: 3600, day: 86400};

/** How long what it leaves lasts, the longest of it: "Concentration, up to 1 minute"; null for one that leaves nothing timed. */
function durationText(definition, {area, effects}) {
  const held = [area?.persistence, definition.summon, definition.transform, definition.concentration, ...(effects ?? [])].filter(Boolean);
  const seconds = Math.max(0, ...held.map(({duration}) => (Number(duration?.value) || 0) * (SECONDS[String(duration?.units ?? duration?.unit).replace(/s$/u, "")] ?? 0)));
  if ( !seconds ) return null;
  const lang = globalThis.game?.i18n?.lang ?? "en";
  const unit = ["day", "hour", "minute"].find(each => (seconds % SECONDS[each]) === 0);
  const time = unit ? new Intl.NumberFormat(lang, {style: "unit", unit, unitDisplay: "long"}).format(seconds / SECONDS[unit])
    : localize(`WILDPATH.PROMPT.Configure.${(seconds > 6) ? "Rounds" : "Round"}`, {count: Math.ceil(seconds / 6)});
  return startsConcentration(definition) ? localize("WILDPATH.PROMPT.Configure.Concentration", {time}) : time;
}

// The terms a creature's own numbers settle, shown as those numbers ("2d8 + 4", not "2d8 + spellmod").
const CREATURE_TERMS = new Set(["ability-score", "ability-modifier", "proficiency-bonus", "character-level", "class-level", "spellcasting-modifier"]);

function withOwnNumbers(expression, actorSystem) {
  if ( Array.isArray(expression) ) return expression.map(entry => withOwnNumbers(entry, actorSystem));
  if ( !expression || (typeof expression !== "object") ) return expression;
  if ( CREATURE_TERMS.has(expression.type) ) {
    const worked = evaluateValueExpression(expression, {actorSystem});
    return worked.ok ? {type: "constant", value: worked.value} : expression;
  }
  return Object.fromEntries(Object.entries(expression).map(([key, value]) => [key, withOwnNumbers(value, actorSystem)]));
}

/** The level of a spell slot's pool ("3"); undefined for any other resource. */
const slotLevelOf = id => /^spell-slot\.(\d+)$/u.exec(id)?.[1];

/** One spell slot as a cost ("Level 3 spell slot"): its pool's name is plural. Undefined for any other resource. */
function slotCost(id) {
  if ( id === PACT_SLOT_POOL ) return localize("WILDPATH.SPELLCASTING.PactCost");
  const level = slotLevelOf(id);
  return level && localize("WILDPATH.SPELLCASTING.SlotCost", {level});
}

function previewLines({definition, actorSystem, preview, numbers={}}) {
  const pools = new Map((actorSystem?.pools ?? []).map(pool => [pool.id, pool.label ?? pool.id]));
  // The configured types (a Breath Weapon's chosen fire), and each formula at the creature's own levels ("2d10", not a table).
  const typeOf = new Map((preview.damageTypes ?? []).map(entry => [entry.componentId, entry.damageType ?? ""]));
  const shown = entry => {
    const text = formatFormula(withOwnNumbers(selectTableRows(entry.expression, {actorSystem}), actorSystem));
    return (text === null) ? entry.formula : wordedFormula(firstTableRows(text), localize, pools).replaceAll("+ -", "− ");
  };
  const lines = [];
  // A built-in resource ("economy.action") reads as its own label ("Action"); a pool as its name.
  const labelOf = id => slotCost(id) ?? pools.get(id) ?? localize(globalThis.CONFIG?.WILDPATH?.ECONOMY_RESOURCES?.[id]?.label ?? id);
  // One line for each, though a choice adds to what the Action already spends of it (a wand's further charges).
  const spent = new Map();
  for ( const {resourceId, amount} of preview.costs?.payment?.selectedPaymentPlan?.resources ?? [] ) spent.set(resourceId, (spent.get(resourceId) ?? 0) + amount);
  const spends = [...spent].map(([id, amount]) => ((id === "economy.movement") ? localize("WILDPATH.CAROUSEL.MovementLeft", {feet: amount})
    : `${labelOf(id)}${amount > 1 ? ` ×${amount}` : ""}`));
  if ( spends.length ) lines.push([localize("WILDPATH.PROMPT.Configure.Spends"), spends.join(", ")]);
  if ( definition.metadata?.openedAttack ) lines.push([localize("WILDPATH.PROMPT.Configure.ExtraAttack"),
    localize(definition.metadata.openedAttack.label ?? "WILDPATH.PROMPT.Configure.ExtraAttackOther")]);
  // What an enchantment goes on, which it asks for when used.
  const gear = definition.enchant && definition.configuration?.find(choice => choice.id === definition.enchant.choiceId)?.optionsFrom;
  if ( gear ) lines.push([localize("WILDPATH.PROMPT.Configure.Enchants.Label"), localize(`WILDPATH.PROMPT.Configure.Enchants.${gear.kinds?.includes("ammunition") ? "ammunition" : !gear.kinds?.includes("weapon") ? "item" : gear.melee ? "melee" : "weapon"}`)]);
  const range = rangeText(preview.range);
  if ( range ) lines.push([localize("WILDPATH.PROMPT.Configure.Range.Label"), range]);
  const size = preview.area?.size?.value;
  if ( preview.area?.shape && Number.isFinite(size) ) {
    const each = localize(`WILDPATH.PROMPT.Configure.Area.${preview.area.shape}`, {feet: size});
    const count = Number(preview.area.count);
    lines.push([localize("WILDPATH.PROMPT.Configure.Area.Label"), (count > 1) ? localize("WILDPATH.PROMPT.Configure.Area.Several", {count, area: each}) : each]);
  }
  const i18n = globalThis.game?.i18n;
  const typeLabel = type => (type && i18n ? damageTypeLabel(type, i18n) : type ?? "");
  // A formula neither formatter can write is left out rather than shown as an id.
  const plus = (text, modifier) => (modifier ? `${text} ${modifier < 0 ? "−" : "+"} ${Math.abs(modifier)}` : text);
  if ( Number.isFinite(numbers.hit) ) lines.push([localize("WILDPATH.PROMPT.Configure.ToHit"), signed(numbers.hit)]);
  const own = new Set((definition.damage ?? []).filter(entry => entry.provenance === "weapon-base").map(entry => entry.id));
  // The least and most they can be rolled as lead, the formula after them: "5~11 Fire (2d4 + 3)". Without them, the formula alone.
  const ends = outcomeEnds(definition, {actorSystem, ...numbers.rolled});
  const led = (range, formula) => ((!range || (range === formula)) ? formula : /^\d+$/u.test(formula) ? range : `${range} (${formula})`);
  const dealtRanges = amountRanges(ends.damage);
  const dealt = rangesText(dealtRanges, {i18n, typeLabel});
  // One type is said by the range.
  const formulaType = type => ((dealtRanges.length === 1) ? "" : typeLabel(type));
  const damage = (preview.damageExpressions ?? [])
    .map(entry => ((numbers.baseExpression && own.has(entry.componentId)) ? {...entry, expression: numbers.baseExpression} : entry))
    .filter(entry => shown(entry) != null)
    .map((entry, index) => `${plus(shown(entry), index ? 0 : numbers.damage)} ${formulaType(typeOf.get(entry.componentId))}`.trim());
  // What its user's rules add to every hit (Radiant Strikes) or take from it (Ray of Enfeeblement).
  const extra = damage.length ? (numbers.extra ?? []).filter(entry => shown(entry) != null)
    .map(entry => ` ${entry.less ? "−" : "+"} ${shown(entry)} ${entry.less ? "" : formulaType(entry.damageType)}`.trimEnd()) : [];
  if ( damage.length ) lines.push([localize("WILDPATH.PROMPT.Configure.Damage"), led(dealt, damage.join(" + ") + extra.join(""))]);
  const healing = (preview.healing?.components ?? []).map(entry => (entry.amount?.damage ? dealtShare(entry, typeLabel) : shown(entry)))
    .filter(Boolean);
  // Its targets' only: with some for its user (`appliesTo`) or of both kinds, no one number says it.
  const healedRanges = (definition.healing ?? []).some(entry => entry.appliesTo) ? [] : amountRanges(ends.healing, "healingType");
  const healed = (healedRanges.length === 1) ? rangesText(healedRanges, {i18n}) : null;
  const temporary = definition.healing?.every(entry => entry.healingType === "temporary");
  if ( healing.length ) lines.push([localize(temporary ? "WILDPATH.CHAT.Roll.TemporaryHitPoints" : "WILDPATH.PROMPT.Configure.Healing"),
    led(healed, plus(healing.join(" + "), numbers.healing))]);
  // What its effects add to a Hit Point maximum (Aid's 5, more with a higher slot).
  const maximum = (preview.effects ?? definition.effects ?? []).flatMap(effect => effect.ruleElements ?? [])
    .filter(rule => (rule.type === "Modifier") && rule.data?.domains?.includes("resources.health.max") && !rule.predicate)
    .map(rule => shown({expression: rule.data.valueExpression ?? {type: "constant", value: rule.data.value}})).filter(Boolean);
  if ( maximum.length ) lines.push([localize("WILDPATH.PROMPT.Configure.MaxHitPoints"), `+${maximum.join(" + ")}`]);
  // Its user's bonus to its spells' DC counts on a written one too (a scroll's), as when it is used.
  const dc = numbers.dc ?? definition.save?.dc?.value;
  if ( definition.save ) {
    const {check} = definition.save;
    const ability = check ? check.map(pick => localize(pickLabel(pick) ?? pick)).join(" / ")
      : localize(globalThis.CONFIG?.WILDPATH?.ABILITIES?.[definition.save.ability]?.label ?? definition.save.ability ?? "");
    lines.push([localize(check ? "WILDPATH.BUILDER.Summary.TargetCheck" : "WILDPATH.PROMPT.Configure.Save"), (dc != null) ? localize("WILDPATH.PROMPT.Configure.SaveDC", {ability, dc}) : ability]);
  }
  const duration = durationText(definition, preview);
  if ( duration ) lines.push([localize("WILDPATH.PROMPT.Configure.Duration"), duration]);
  // A Material component with a cost, shown and never charged.
  if ( definition.metadata?.materials ) lines.push([localize("WILDPATH.PROMPT.Configure.Materials"), String(definition.metadata.materials)]);
  return lines;
}

/**
 * Healing read from the damage dealt (`amount.damage`) has no number before the roll: it reads as its share of that
 * damage, all of it (the expression is the amount itself), half (the amount over 2, rounded down) or one worked out from it.
 */
function dealtShare({amount, expression}, typeLabel) {
  const isAmount = value => (value?.type === "context") && (value.path === "amount");
  // Rounded down either way: floor() around a divide, or the formula grammar's own divide with round "floor".
  const halved = (expression?.type === "floor") ? expression.value : (expression?.round === "floor") ? expression : null;
  const share = isAmount(expression) ? "Whole"
    : ((halved?.type === "divide") && isAmount(halved.numerator ?? halved.left)
      && (formatFormula(halved.denominator ?? halved.right) === "2")) ? "Half" : "Part";
  const types = (amount.damage === "all") ? "" : amount.damage.map(typeLabel).join(", ");
  // An empty {types} (any damage type) leaves a double space in the sentence.
  return localize(`WILDPATH.PROMPT.Configure.HealingDealt.${share}`, {types}).replace(/\s+/gu, " ");
}

/* -------------------------------------------- */

/**
 * View models carry `WILDPATH.*` keys (plus `labelData`) for the system's own copy; author-written labels
 * pass through `localize` unchanged. Parsing still reads ids from the unlocalized view model.
 */
function localizeViewModel(viewModel) {
  const text = entry => ({...entry, label: localize(entry.label, entry.labelData)});
  const i18n = globalThis.game?.i18n;
  // A damage type is named by its value, from lang/en.json or (a homebrew type) its id.
  const option = control => entry => ((control.type === PROMPT_CONTROL_TYPES.DAMAGE_TYPE) && i18n
    ? {...entry, label: damageTypeLabel(String(entry.value), i18n)} : text(entry));
  return {
    ...viewModel,
    title: rollFlavor(viewModel.rollLabel, i18n) ?? localize(viewModel.title, viewModel.titleData),
    controls: viewModel.controls.map(control => ({...text(control), options: (control.options ?? []).map(option(control)),
      // A bonus die's second field (Bane's total with every die).
      ...(control.total ? {total: text(control.total)} : {}), ...(control.doubles ? {doubles: text(control.doubles)} : {}),
      ...(control.range ? {range: text(control.range)} : {})}))
  };
}

function localize(key, data=null) {
  const i18n = globalThis.game?.i18n;
  if ( typeof key !== "string" || !i18n ) return key;
  // A data value that is itself a system key (a Metamagic option's name, a damage type) is localized first.
  const own = value => ((typeof value === "string") && value.startsWith("WILDPATH.") ? i18n.localize(value) : value);
  return data ? i18n.format(key, Object.fromEntries(Object.entries(data).map(([name, value]) => [name, own(value)])))
    : i18n.localize(key);
}

/** The most characters of an option that show in a select beside its label, in a dialog of Foundry's own width. */
const BESIDE_LABEL = 28;

function renderPromptContent(viewModel, {asButtons=false}={}) {
  // A choice asks a question (an offer's "Hero's attack roll of 17 missed."): the
  // question above its options, full width, instead of a narrow label column it wraps in.
  // So does any prompt with an option too long for the field beside a label, which a select would cut.
  const stacked = (viewModel.requestType === RESOLUTION_REQUEST_TYPES.CHOICE)
    || viewModel.controls.some(control => control.options.some(option => String(option.label).length > BESIDE_LABEL));
  const controls = (asButtons || (viewModel.requestType === RESOLUTION_REQUEST_TYPES.REACTION_CHOICE))
    // Its options are the dialog's buttons (optionButtons): only its question here.
    ? viewModel.controls.map(control => `<p>${escapeHtml(control.label)}</p>`).join("")
    : viewModel.controls.map(control => renderControl({...control, stacked})).join("");
  return `
    <section class="wildpath-prompt" data-resolution-id="${escapeHtml(viewModel.resolutionId)}" data-request-id="${escapeHtml(viewModel.requestId)}">
      ${controls}
    </section>
  `;
}

function renderControl(control) {
  switch ( control.type ) {
    case PROMPT_CONTROL_TYPES.BOOLEAN:
      return renderBooleanControl(control);
    case PROMPT_CONTROL_TYPES.NUMBER:
      return renderNumberControl(control);
    case PROMPT_CONTROL_TYPES.SELECT_MANY:
      return renderSelectManyControl(control);
    case PROMPT_CONTROL_TYPES.RESOURCE:
    case PROMPT_CONTROL_TYPES.DAMAGE_TYPE:
    case PROMPT_CONTROL_TYPES.SELECT_ONE:
      return renderSelectOneControl(control);
    case PROMPT_CONTROL_TYPES.ROLL_NATURAL:
    case PROMPT_CONTROL_TYPES.ROLL_TOTAL:
      return renderRollControl(control);
    case PROMPT_CONTROL_TYPES.TARGET_LIST:
      return renderTargetListControl(control);
    case PROMPT_CONTROL_TYPES.GENERIC:
    default:
      return renderGenericControl(control);
  }
}

function renderSelectOneControl(control) {
  // One an Action's user may leave unanswered.
  const none = control.optional ? `<option value="">${escapeHtml(localize("WILDPATH.PROMPT.PickNothing"))}</option>` : "";
  const options = control.options.map(option => {
    const selected = valuesEqual(control.defaultValue, option.value) ? " selected" : "";
    return `<option value="${escapeHtml(option.id)}"${selected}>${escapeHtml(option.label)}</option>`;
  }).join("");
  return `
    <div class="form-group${control.stacked ? " stacked" : ""}">
      <label for="wildpath-${escapeHtml(control.id)}">${escapeHtml(control.label)}</label>
      <select id="wildpath-${escapeHtml(control.id)}" name="choice:${escapeHtml(control.choiceId ?? control.id)}"${control.required ? " required" : ""}>
        ${none}${options}
      </select>
    </div>
  `;
}

/** A budgeted choice's options that are alike (three Level 1 slots), as one row each: `{label, value, ids}`. */
function pickRows({options}) {
  const rows = new Map();
  for ( const {id, label, value} of options ) {
    const key = JSON.stringify([label, value]);
    if ( rows.has(key) ) rows.get(key).ids.push(id);
    else rows.set(key, {label, value, ids: [id]});
  }
  return [...rows.values()];
}

/** The form field of a row's number. */
const pickField = (control, row) => `choice:${control.choiceId ?? control.id}:${row.ids[0]}`;

/** A choice whose picks share a budget (Arcane Recovery's slots): a number for each kind, as shares are, not a box for each. */
function renderBudgetControl(control) {
  const ticked = new Set((Array.isArray(control.defaultValue) ? control.defaultValue : []).map(String));
  const rows = pickRows(control).map(row => {
    const worth = finiteNumber(row.value) ?? 0;
    const most = (worth > 0) ? Math.min(row.ids.length, Math.floor(control.budgetTotal / worth)) : row.ids.length;
    const name = escapeHtml(pickField(control, row));
    return `
      <div class="form-group">
        <label for="wildpath-${name}">${escapeHtml(localize("WILDPATH.PROMPT.PickUpTo", {label: row.label, count: most}))}</label>
        <input id="wildpath-${name}" name="${name}" type="number" min="0" max="${most}" step="1" value="${row.ids.filter(id => ticked.has(id)).length}" data-worth="${worth}">
      </div>`;
  }).join("");
  const hint = rows ? `${escapeHtml(localize("WILDPATH.PROMPT.PickTotal", {total: control.budgetTotal}))} <output>0</output>`
    : escapeHtml(localize("WILDPATH.PROMPT.PickNone"));
  return `
    <fieldset class="form-group" data-total="${control.budgetTotal}">
      <legend>${escapeHtml(control.label)}</legend>
      ${rows}
      <p class="hint">${hint}</p>
    </fieldset>
  `;
}

function renderSelectManyControl(control) {
  if ( control.budgetTotal != null ) return renderBudgetControl(control);
  // Its defaults ticked (Careful Spell's allies).
  const ticked = new Set((Array.isArray(control.defaultValue) ? control.defaultValue : []).map(String));
  const options = control.options.map(option => `
    <label class="checkbox">
      <input type="checkbox" name="choice:${escapeHtml(control.choiceId ?? control.id)}" value="${escapeHtml(option.id)}"${ticked.has(String(option.id)) ? " checked" : ""}>
      <span>${escapeHtml(option.label)}</span>
    </label>
  `).join("");
  const bounds = [["min", "WILDPATH.PROMPT.PickAtLeast"], ["max", "WILDPATH.PROMPT.PickAtMost"]].filter(([bound]) => Number.isFinite(control[bound]));
  return `
    <fieldset class="form-group"${bounds.map(([bound]) => ` data-${bound}="${control[bound]}"`).join("")}>
      <legend>${escapeHtml(control.label)}</legend>
      ${options}
      ${bounds.length ? `<p class="hint">${bounds.map(([bound, key]) => escapeHtml(localize(key, {count: control[bound]}))).join(" ")}</p>` : ""}
    </fieldset>
  `;
}

/**
 * Confirm waits while fewer or more boxes are ticked than a list takes (Slow's "up to six"), or a budget's numbers add up to more
 * than its total (shown as they change) or one is outside its bounds (DialogV2 submits on the click, so the browser never
 * checks them), rather than losing the Action to a refusal.
 */
export function limitTicks(root) {
  const lists = [...(root?.querySelectorAll?.("fieldset[data-min], fieldset[data-max], fieldset[data-total]") ?? [])];
  const over = list => {
    if ( list.dataset.total == null ) {
      const ticked = list.querySelectorAll("input:checked").length;
      return (ticked > Number(list.dataset.max ?? Infinity)) || (ticked < Number(list.dataset.min ?? 0));
    }
    const inputs = [...list.querySelectorAll("input[data-worth]")];
    const spent = inputs.reduce((sum, input) => sum + ((Number(input.value) || 0) * Number(input.dataset.worth)), 0);
    const shown = list.querySelector("output");
    if ( shown ) shown.textContent = String(spent);
    return (spent > Number(list.dataset.total)) || inputs.some(input => !input.validity.valid);
  };
  const apply = () => root.querySelector('button[data-action="ok"]')?.toggleAttribute("disabled", lists.map(over).includes(true));
  for ( const list of lists ) list.addEventListener("input", apply);
  if ( lists.length ) apply();
}

function renderBooleanControl(control) {
  return `
    <div class="form-group">
      <label for="wildpath-${escapeHtml(control.id)}">${escapeHtml(control.label)}</label>
      <select id="wildpath-${escapeHtml(control.id)}" name="choice:${escapeHtml(control.choiceId ?? control.id)}"${control.required ? " required" : ""}>
        <option value="true"${control.defaultValue === true ? " selected" : ""}>${escapeHtml(localize("WILDPATH.PROMPT.Yes"))}</option>
        <option value="false"${control.defaultValue === false ? " selected" : ""}>${escapeHtml(localize("WILDPATH.PROMPT.No"))}</option>
      </select>
    </div>
  `;
}

/**
 * A number field's min or max attribute, only for a plain number: a bound written as an expression (Arcane Vigor's dice
 * up to its slot level) may read another choice in the same form, so it is left to the authority's check on submit.
 */
function numberBound(name, value) {
  return Number.isFinite(value) ? ` ${name}="${value}"` : "";
}

function renderNumberControl(control) {
  const min = numberBound("min", control.min);
  const max = numberBound("max", control.max);
  const value = control.defaultValue == null ? "" : ` value="${escapeHtml(control.defaultValue)}"`;
  return `
    <div class="form-group">
      <label for="wildpath-${escapeHtml(control.id)}">${escapeHtml(control.label)}</label>
      <input id="wildpath-${escapeHtml(control.id)}" name="choice:${escapeHtml(control.choiceId ?? control.id)}" type="number"${min}${max}${value}${control.required ? " required" : ""}>
    </div>
  `;
}

function renderRollControl(control) {
  const name = control.type === PROMPT_CONTROL_TYPES.ROLL_NATURAL ? "natural" : "total";
  const min = numberBound("min", control.min);
  const max = numberBound("max", control.max);
  // With bonus dice (Bless), the total of every die as well.
  const total = control.total ? `
    <div class="form-group">
      <label for="wildpath-roll-total">${escapeHtml(control.total.label)}</label>
      <input id="wildpath-roll-total" name="total" type="number" step="1"${control.total.min == null ? "" : ` min="${escapeHtml(control.total.min)}"`}${control.total.max == null ? "" : ` max="${escapeHtml(control.total.max)}"`} required>
    </div>` : "";
  const doubles = control.doubles ? `
    <label class="checkbox"><input name="doubles" type="checkbox"> ${escapeHtml(control.doubles.label)}</label>` : "";
  // What it adds, why it has Advantage or Disadvantage, and what its total can be, read out with its field.
  const about = [(control.parts ?? []).map(part => `${localize(part.name)} ${part.value}`).join(", "),
    ...(control.reasons ?? []).map(reason => rollReasonText(reason, {localize, format: localize})), control.range?.label].filter(Boolean);
  return `
    <div class="form-group">
      <label for="wildpath-roll">${escapeHtml(control.label)}</label>
      <input id="wildpath-roll" name="${name}" type="number" step="1"${min}${max} required autofocus${about.length ? ' aria-describedby="wildpath-roll-about"' : ""}>
    </div>${about.length ? `
    <div id="wildpath-roll-about">${about.map(line => `<span class="roll-parts">${escapeHtml(line)}</span>`).join("")}</div>` : ""}${total}${doubles}
  `;
}

function renderTargetListControl(control) {
  // Each target's share of the instances, 0 for none.
  if ( control.instances != null ) return `
    <fieldset class="form-group">
      <legend>${escapeHtml(control.label)}</legend>
      ${control.options.map(option => `
        <div class="form-group">
          <label for="wildpath-share-${escapeHtml(option.id)}">${escapeHtml(option.label)}</label>
          <input id="wildpath-share-${escapeHtml(option.id)}" name="share:${escapeHtml(option.id)}" type="number" min="0"
            max="${escapeHtml(control.instances)}" step="1" value="${escapeHtml(option.share ?? 0)}"${option.selectable ? "" : " disabled"}>
        </div>
      `).join("")}
    </fieldset>
  `;
  const options = control.options.map(option => `
    <label class="checkbox">
      <input type="checkbox" name="targetIds" value="${escapeHtml(option.id)}"${option.selected ? " checked" : ""}${option.selectable ? "" : " disabled"}>
      <span>${escapeHtml(option.label)}</span>
    </label>
  `).join("");
  return `
    <fieldset class="form-group"${Number.isFinite(control.max) ? ` data-max="${control.max}"` : ""}>
      <legend>${escapeHtml(control.label)}</legend>
      ${options}
    </fieldset>
  `;
}

function renderGenericControl(control) {
  return `
    <div class="form-group">
      <label for="wildpath-value">${escapeHtml(control.label)}</label>
      <input id="wildpath-value" name="value" type="text"${control.required ? " required" : ""}>
    </div>
  `;
}

/* -------------------------------------------- */

/**
 * A reaction whose push its chooser aims (its candidate's `aim`): its landing clicked once it is chosen, as `point`
 * (`placeAim(aim, reactor)` resolves to the point, or null when cancelled, which declines it). The authority checks it.
 */
async function aimedValue(request, value, placeAim) {
  const candidate = (request.type === RESOLUTION_REQUEST_TYPES.REACTION_CHOICE) && value?.candidateId
    ? (request.payload?.candidates ?? []).find(entry => entry?.id === value.candidateId) : null;
  if ( !candidate?.aim || (typeof placeAim !== "function") ) return value;
  const point = await placeAim(candidate.aim, candidate.reactor);
  return point ? {...value, point: {x: Number(point.x), y: Number(point.y)}} : {decision: "decline"};
}

function valueFromDialogResponse(viewModel, response) {
  if ( viewModel.requestType === RESOLUTION_REQUEST_TYPES.REACTION_CHOICE ) {
    return reactionChoiceValueFromForm(viewModel, response);
  }
  if ( viewModel.requestType === RESOLUTION_REQUEST_TYPES.ACTION_CONFIGURATION ) {
    return {choices: actionConfigurationChoicesFromForm(viewModel, response)};
  }
  if ( viewModel.requestType === RESOLUTION_REQUEST_TYPES.ROLL ) {
    return rollValueFromForm(viewModel, response);
  }
  if ( viewModel.requestType === RESOLUTION_REQUEST_TYPES.TARGET_SELECTION ) {
    return targetSelectionValueFromForm(viewModel, response);
  }
  if ( viewModel.requestType === RESOLUTION_REQUEST_TYPES.TARGET_REFINEMENT ) {
    return targetRefinementValueFromForm(viewModel, response);
  }
  return genericValueFromForm(viewModel, response);
}

function actionConfigurationChoicesFromForm(viewModel, response) {
  const choices = {};
  for ( const control of viewModel.controls ) {
    const name = `choice:${control.choiceId ?? control.id}`;
    switch ( control.choiceType ) {
      case ACTION_CHOICE_TYPES.BOOLEAN:
        choices[control.choiceId] = formValue(response, name) === "true";
        break;
      case ACTION_CHOICE_TYPES.NUMBER:
        // An empty box is no answer, not 0.
        if ( finiteNumber(formValue(response, name)) !== null ) choices[control.choiceId] = finiteNumber(formValue(response, name));
        break;
      case ACTION_CHOICE_TYPES.SELECT_MANY:
        choices[control.choiceId] = {values: (control.budgetTotal == null) ? formValues(response, name)
          : pickRows(control).flatMap(row => row.ids.slice(0, Math.max(0, Number(formValue(response, pickField(control, row))) || 0)))};
        break;
      case ACTION_CHOICE_TYPES.RESOURCE:
        choices[control.choiceId] = {paymentOptionId: formValue(response, name)};
        break;
      case ACTION_CHOICE_TYPES.DAMAGE_TYPE:
        choices[control.choiceId] = {damageType: formValue(response, name)};
        break;
      case ACTION_CHOICE_TYPES.SELECT_ONE:
      case ACTION_CHOICE_TYPES.OPTION:
      default:
        if ( formValue(response, name) !== "" ) choices[control.choiceId] = {optionId: formValue(response, name)};
        break;
    }
  }
  return choices;
}

function rollValueFromForm(viewModel, response) {
  const control = viewModel.controls[0] ?? {};
  const natural = formValue(response, "natural");
  const total = formValue(response, "total");
  return {
    requestId: viewModel.rollRequest?.id ?? viewModel.requestId,
    resolutionId: viewModel.rollRequest?.resolutionId ?? viewModel.resolutionId,
    type: viewModel.rollRequest?.type ?? null,
    inputMode: control.inputMode ?? null,
    ...(natural != null ? {natural: Number(natural)} : {}),
    ...(total != null ? {total: Number(total)} : {}),
    ...((control.doubles && [true, "on", "true"].includes(formValue(response, "doubles"))) ? {doubles: true} : {})
  };
}

function targetSelectionValueFromForm(viewModel, response) {
  const control = viewModel.controls[0] ?? {};
  const selected = new Set(formValues(response, "targetIds").map(String));
  const targets = control.options
    .filter(option => selected.has(option.id))
    .map(option => clonePromptData(option.value, "target.value"));
  return {
    targetIds: [...selected],
    targets
  };
}

function targetRefinementValueFromForm(viewModel, response) {
  const control = viewModel.controls[0] ?? {};
  // Shares: each target given any is selected with its count; one given none is deselected.
  if ( control.instances != null ) {
    const decisions = control.options.flatMap(option => {
      const count = Number(formValue(response, `share:${option.id}`) ?? option.share ?? 0) || 0;
      if ( count > 0 ) return [{operation: "select", targetId: option.id, count}];
      return option.selected ? [{operation: "deselect", targetId: option.id}] : [];
    });
    return {decisions, targeting: {decisions}};
  }
  const selected = new Set(formValues(response, "targetIds").map(String));
  const decisions = control.options.flatMap(option => {
    const wasSelected = option.selected === true;
    const isSelected = selected.has(option.id);
    if ( wasSelected === isSelected ) return [];
    return [{
      operation: isSelected ? "select" : "deselect",
      targetId: option.id
    }];
  });
  return {
    decisions,
    targeting: {decisions}
  };
}

function genericValueFromForm(viewModel, response) {
  const control = viewModel.controls[0] ?? {};
  // Shares of a total (divided healing): each creature's number, 0 for none.
  if ( control.choiceId && (control.instances != null) ) return {
    choices: {[control.choiceId]: Object.fromEntries(control.options.map(option => [option.id,
      Number(formValue(response, `share:${option.id}`) ?? option.share ?? 0) || 0]))}
  };
  // Several picks (Careful Spell's creatures): every ticked one.
  if ( control.choiceId && (control.type === PROMPT_CONTROL_TYPES.SELECT_MANY) ) return {
    choices: {[control.choiceId]: formValues(response, `choice:${control.choiceId}`)}
  };
  if ( control.choiceId ) return {
    choices: {
      [control.choiceId]: formValue(response, `choice:${control.choiceId}`)
    }
  };
  return formValue(response, "value");
}

function formValue(response, name) {
  if ( response == null ) return null;
  if ( typeof response.get === "function" ) return response.get(name);
  if ( Object.hasOwn(response, name) ) return response[name];
  return null;
}

function formValues(response, name) {
  if ( response == null ) return [];
  if ( typeof response.getAll === "function" ) return response.getAll(name);
  const value = Object.hasOwn(response, name) ? response[name] : null;
  if ( value == null ) return [];
  // V14's FormDataExtended gives each unticked checkbox of a shared name as null.
  return (Array.isArray(value) ? value : [value]).filter(entry => (entry != null) && (entry !== ""));
}

function resolveDialogV2({DialogV2, context}) {
  return DialogV2
    ?? context.DialogV2
    ?? context.foundry?.applications?.api?.DialogV2
    ?? globalThis.foundry?.applications?.api?.DialogV2
    ?? null;
}

function canAnswerLocally(request, context) {
  const currentUser = context.currentUser ?? globalThis.game?.user ?? null;
  const isGM = context.isGM ?? currentUser?.isGM ?? false;
  const authority = request.authority ?? request.chooser ?? request.payload?.rollRequest?.authority ?? request.payload?.rollRequest?.chooser;
  const kind = typeof authority === "string" ? authority : authority?.kind ?? authority?.type ?? null;
  if ( !kind || kind === "automatic" || kind === "local" ) return true;
  if ( uniqueStrings(context.remoteAuthorityKinds ?? []).includes(kind) ) return false;
  if ( kind === "gm" ) return isGM === true;
  if ( kind === "specific" ) {
    const currentRefs = uniqueStrings([context.currentUserId, context.currentUserRef, currentUser?.id, currentUser?.uuid]);
    const expectedRefs = uniqueStrings([
      authority.userId,
      authority.userRef,
      authority.id,
      ...(authority.userIds ?? []),
      ...(authority.userRefs ?? [])
    ]);
    return !expectedRefs.length || expectedRefs.some(ref => currentRefs.includes(ref)) || currentRefs.includes(context.expectedChooserUserId);
  }
  const localKinds = uniqueStrings(context.localAuthorityKinds ?? context.authorityKinds ?? []);
  return !localKinds.length || localKinds.includes(kind);
}

function promptFailure({id, request, status=PROMPT_PORT_OUTCOMES.FAILURE, code, reason}) {
  return {
    ok: false,
    status,
    code,
    reason,
    requestId: request.id,
    resolutionId: request.resolutionId,
    type: request.type,
    responseType: request.expectedResponseType,
    metadata: {adapterId: id}
  };
}

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function valuesEqual(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}

function uniqueStrings(values) {
  return [...new Set((Array.isArray(values) ? values : [values]).filter(value => value != null && value !== "").map(String))];
}
