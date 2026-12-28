/**
 * Ability scores at character creation (G8, 2024): the standard array, point buy (27 points, 8 to 15), or six rolls of
 * 4d6 keeping the highest three, assigned to the six abilities. Typing scores on the sheet stays possible. A
 * background's increases come after, when it is added (applications/level-up.mts).
 */
import {increasesOf, POINT_BUY, STANDARD_ARRAY, pointBuySpent, usesPool} from "../helpers/level-up.mjs";
import {requestShownDice} from "../adapters/foundry-digital-roll-provider.mjs";

type Data = Record<string, unknown>;
interface ScoreActor {name: string; items?: Iterable<unknown>; update(data: Data): Promise<unknown>}
interface Globals {
  foundry: {applications: {api: {DialogV2: {wait(config: Data): Promise<unknown>}}}; utils: {escapeHTML(text: string): string}};
  game: {i18n: {localize(key: string): string; format(key: string, data: Data): string}};
  CONFIG: {WILDPATH: {ABILITIES: Record<string, {label: string; hint?: string}>}};
  ChatMessage: {getSpeaker(data: Data): Data};
}

const globals = () => globalThis as unknown as Globals;
const localize = (key: string) => globals().game.i18n.localize(key);
const format = (key: string, data: Data) => globals().game.i18n.format(key, data);

const tooltip = (key?: string) => (key ? ` data-tooltip="${key}"` : "");

/** The dialog's form: a method, and per ability a value from the pool (array, rolls) or a bought score. */
function content(abilities: string[]) {
  const {ABILITIES} = globals().CONFIG.WILDPATH;
  const rows = abilities.map(ability => `<label class="ability-score-row"${tooltip(ABILITIES[ability]?.hint)}>${localize(ABILITIES[ability]?.label ?? ability)}
    <select name="pick.${ability}" data-pool></select>
    <input type="number" name="buy.${ability}" value="8" min="8" max="15" step="1" data-buy hidden></label>`).join("");
  return `<div class="wildpath ability-scores">
    <label>${localize("WILDPATH.ABILITYSCORES.Method")} <select name="method">
      <option value="array">${localize("WILDPATH.ABILITYSCORES.Array")}</option>
      <option value="pointBuy">${localize("WILDPATH.ABILITYSCORES.PointBuy")}</option>
      <option value="roll">${localize("WILDPATH.ABILITYSCORES.Roll")}</option></select></label>
    <p class="hint" data-hint></p>
    <button type="button" data-roll hidden>${localize("WILDPATH.ABILITYSCORES.RollButton")}</button>
    <div class="ability-score-grid">${rows}</div></div>`;
}

/** Show the chosen method's controls, keep the pool's options, and enable OK only for a complete, legal set. */
function watch(form: HTMLFormElement, abilities: string[], actor: ScoreActor) {
  let rolled: number[] = [];
  const ok = form.querySelector<HTMLButtonElement>('button[data-action="ok"]');
  const method = form.querySelector<HTMLSelectElement>('select[name="method"]')!;
  const hint = form.querySelector<HTMLElement>("[data-hint]")!;
  const rollButton = form.querySelector<HTMLButtonElement>("[data-roll]")!;
  const picks = abilities.map(ability => form.querySelector<HTMLSelectElement>(`select[name="pick.${ability}"]`)!);
  const buys = abilities.map(ability => form.querySelector<HTMLInputElement>(`input[name="buy.${ability}"]`)!);
  const pool = () => (method.value === "roll" ? rolled : [...STANDARD_ARRAY]);
  const fill = () => {
    const values = pool();
    picks.forEach((select, index) => {
      select.innerHTML = `<option value=""></option>${values.map(value => `<option value="${value}">${value}</option>`).join("")}`;
      // The array goes on in order, so a confirm at once gives 15 to the first ability; rolls wait to be placed.
      select.value = method.value === "array" ? String(values[index] ?? "") : "";
    });
  };
  const check = () => {
    const buying = method.value === "pointBuy";
    for ( const select of picks ) select.hidden = buying;
    for ( const input of buys ) input.hidden = !buying;
    rollButton.hidden = method.value !== "roll";
    let valid;
    if ( buying ) {
      const spent = pointBuySpent(buys.map(input => Number(input.value)));
      hint.textContent = spent === null ? localize("WILDPATH.ABILITYSCORES.OutOfRange")
        : format("WILDPATH.ABILITYSCORES.Points", {spent, budget: POINT_BUY.budget});
      valid = (spent !== null) && (spent <= POINT_BUY.budget);
    } else {
      hint.textContent = method.value === "roll" ? (rolled.length ? format("WILDPATH.ABILITYSCORES.Rolled", {values: rolled.join(", ")})
        : localize("WILDPATH.ABILITYSCORES.RollFirst")) : localize("WILDPATH.ABILITYSCORES.ArrayHint");
      valid = pool().length === abilities.length && usesPool(picks.map(select => Number(select.value)), pool());
    }
    if ( ok ) ok.disabled = !valid;
  };
  method.addEventListener("change", () => { fill(); check(); });
  form.addEventListener("input", check);
  form.addEventListener("change", check);
  rollButton.addEventListener("click", async () => {
    const {ChatMessage, foundry: {utils: {escapeHTML}}} = globals();
    const flavor = format("WILDPATH.ABILITYSCORES.RollFlavor", {name: actor.name});
    rollButton.disabled = true;
    // With the table's dice (physical dice typed); closed unrolled, the next click rolls the rest, keeping these.
    while ( rolled.length < abilities.length ) {
      const shown = await requestShownDice("4d6kh3", {title: flavor});
      if ( !shown ) break;
      rolled.push(shown.result.total);
      await shown.roll.toMessage({speaker: ChatMessage.getSpeaker({actor}), flavor: escapeHTML(flavor)});
    }
    rollButton.disabled = rolled.length === abilities.length;
    fill();
    check();
  });
  fill();
  check();
}

/**
 * A dialog whose OK button gives its form's answers; null when it is closed or another button (`before`, shown first) is
 * pressed. `watch` gets the form and its OK button once drawn.
 */
export async function askForm({title, content, ok, width, id, watch, before=[]}: {title: string; content: string; ok: string; width?: number; id?: string;
  watch?: (form: HTMLFormElement, ok: HTMLButtonElement | null) => void; before?: Data[]}): Promise<FormData | null> {
  const form = await globals().foundry.applications.api.DialogV2.wait({classes: ["wildpath", "themed", "theme-light"], ...(id ? {id} : {}),
    window: {title}, ...(width ? {position: {width}} : {}), content,
    buttons: [...before, {action: "ok", label: ok, default: !before.length,
      callback: (_event: Event, button: HTMLButtonElement) => (button.form ? new FormData(button.form) : null)}],
    render: (_event: Event, dialog: {element: HTMLElement}) => {
      const element = dialog.element.querySelector("form");
      if ( !element ) return;
      const okButton = element.querySelector<HTMLButtonElement>('button[data-action="ok"]');
      watch?.(element, okButton);
      // Foundry gave its focus to that button, which waits for the choices: disabled, it leaves the keyboard outside the dialog.
      if ( okButton?.disabled ) element.querySelector<HTMLElement>("input:enabled, select:enabled")?.focus();
    },
    rejectClose: false
  });
  return (form instanceof FormData) ? form : null;
}

/** Ask for a creature's six ability scores and set them, with what its Items added to them; false when the dialog is closed. */
export async function chooseAbilityScores(actor: ScoreActor): Promise<boolean> {
  const abilities = Object.keys(globals().CONFIG.WILDPATH.ABILITIES);
  const form = await askForm({title: format("WILDPATH.ABILITYSCORES.Title", {name: actor.name}), content: content(abilities),
    ok: localize("WILDPATH.ABILITYSCORES.Confirm"), watch: element => watch(element, abilities, actor)});
  if ( !form ) return false;
  const prefix = form.get("method") === "pointBuy" ? "buy" : "pick";
  const increases = increasesOf(actor.items ?? []);
  await actor.update(Object.fromEntries(abilities.map(ability => [`system.abilities.${ability}.value`,
    Number(form.get(`${prefix}.${ability}`)) + (increases[ability] ?? 0)])));
  return true;
}
