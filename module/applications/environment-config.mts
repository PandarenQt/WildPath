/**
 * "Water", "Underwater", "Running water" and "Lightly obscured" checkboxes (`flags.wildpath.environment.water`,
 * `.underwater`, `.runningWater`, `.lightlyObscured`) on the Region and Scene config sheets: the tags of a Region's space
 * (a river, fog) or of the whole Scene (underwater), which rule predicates read as `environment.<tag>`. See foundry-v14-environment.mts.
 */

import {checkboxGroup, textGroup} from "./sunlight-config.mjs";

interface TaggedDocument {flags?: {wildpath?: {environment?: Record<string, unknown> | null}}}
interface ConfigApp {document?: TaggedDocument}

const SHEETS = [{hook: "renderRegionConfig", tab: "appearance"}, {hook: "renderSceneConfig", tab: "environment"}] as const;
const TAGS = [
  {tag: "water", label: "WILDPATH.ENVIRONMENT.Water", hint: "WILDPATH.ENVIRONMENT.WaterHint"},
  {tag: "underwater", label: "WILDPATH.ENVIRONMENT.Underwater", hint: "WILDPATH.ENVIRONMENT.UnderwaterHint"},
  {tag: "runningWater", label: "WILDPATH.ENVIRONMENT.RunningWater", hint: "WILDPATH.ENVIRONMENT.RunningWaterHint"},
  // Fog or foliage the GM paints: Lightly Obscured (obscurityAt, foundry-v14-senses.mts), even in Bright Light.
  {tag: "lightlyObscured", label: "WILDPATH.ENVIRONMENT.LightlyObscured", hint: "WILDPATH.ENVIRONMENT.LightlyObscuredHint"}
] as const;

/** Add the checkboxes to its tab, once per render; the sheet's own form submits them with the rest. */
function addEnvironmentFields(app: ConfigApp, element: HTMLElement, tab: string) {
  const panel = element.querySelector(`.tab[data-tab="${tab}"]`);
  if ( !panel || panel.querySelector('[name^="flags.wildpath.environment."]') ) return;
  const tags = app.document?.flags?.wildpath?.environment ?? {};
  for ( const {tag, label, hint} of TAGS ) {
    panel.append(checkboxGroup(`flags.wildpath.environment.${tag}`, tags[tag] === true, label, hint));
  }
  // Running water and underwater are water too (environmentContext holds to it whatever is saved); the boxes only show it.
  const box = (tag: string) => panel.querySelector<HTMLInputElement>(`[name="flags.wildpath.environment.${tag}"]`);
  const water = box("water");
  for ( const kind of [box("runningWater"), box("underwater")] ) {
    kind?.addEventListener("change", () => {
      if ( kind.checked && water ) water.checked = true;
    });
    water?.addEventListener("change", () => {
      if ( !water.checked && kind ) kind.checked = false;
    });
  }
}

/**
 * "Teleport destination" on the Region config sheet (`flags.wildpath.mark`): the name by which an Action's `teleport.to`
 * finds this Region (foundry-v14-teleport.mts). Only a GM opens that sheet.
 */
function addMarkField(app: ConfigApp & {document?: {flags?: {wildpath?: {mark?: string}}}}, element: HTMLElement) {
  const panel = element.querySelector('.tab[data-tab="appearance"]');
  if ( !panel || panel.querySelector('[name="flags.wildpath.mark"]') ) return;
  panel.append(textGroup("flags.wildpath.mark", app.document?.flags?.wildpath?.mark ?? "", "WILDPATH.TELEPORT.Mark", "WILDPATH.TELEPORT.MarkHint"));
}

export function registerEnvironmentConfig() {
  const hooks = (globalThis as {Hooks?: {on(hook: string, fn: (app: ConfigApp, element: HTMLElement) => void): number}}).Hooks;
  for ( const {hook, tab} of SHEETS ) hooks?.on(hook, (app, element) => addEnvironmentFields(app, element, tab));
  hooks?.on("renderRegionConfig", addMarkField);
}
