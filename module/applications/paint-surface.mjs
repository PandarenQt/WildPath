import {foundryAreaFootprint} from "../adapters/foundry-v14-area-placement.mjs";
import {surfaceChoices, surfacesOn} from "../helpers/surfaces.mjs";
import {placeFoundryArea} from "./area-placement.mjs";
import {gmTool, localize} from "./gm-tool.mjs";

/**
 * Painting a surface (water, grease, ice) on the map without a spell: a GM tool among the Token controls while the world
 * uses surfaces. It is placed with an area Action's own clicks, again and again until Esc, and laid by the areas adapter (paint),
 * or taken away there (unpaint).
 */

/** What the GM's `answer` paints: a square of that surface (null takes surfaces away), for that many rounds or, with none, until it is removed. */
export function paintedSurface({surface, size, rounds}={}) {
  const lasting = Math.floor(Number(rounds));
  return {surface: surface || null, rounds: (lasting >= 1) ? lasting : null,
    definition: {targeting: {type: "area"}, area: {shape: "cube", size: {value: Math.max(5, Number(size) || 10), unit: "ft"}, height: {value: 0, unit: "ft"}}}};
}

/** Ask the GM what surface, then lay one at each click. */
export async function askAndPaint({canvas=globalThis.canvas, ui=globalThis.ui, game=globalThis.game,
  Token=globalThis.CONFIG?.Token?.documentClass}={}) {
  const {api: {DialogV2}} = globalThis.foundry.applications;
  const {scene} = canvas ?? {};
  if ( !scene ) return void ui.notifications.warn(localize("WILDPATH.OBJECT.NoScene"));
  // Areas act on the active GM's client alone.
  if ( game.users.activeGM?.id !== game.user.id ) return void ui.notifications.warn(localize("WILDPATH.SURFACE.NotActive"));
  const group = (key, field, hint="") => `<div class="form-group"><label for="wildpath-surface-${key}">${localize(`WILDPATH.SURFACE.${key}`)}</label>
    <div class="form-fields">${field(`id="wildpath-surface-${key}"`)}</div>${hint && `<p class="hint">${localize(hint)}</p>`}</div>`;
  const options = Object.entries(surfaceChoices()).map(([kind, name]) => `<option value="${kind}">${localize(name)}</option>`).join("")
    + `<option value="">${localize("WILDPATH.SURFACE.Remove")}</option>`;
  const answer = await DialogV2.input({classes: ["wildpath", "themed", "theme-light"], window: {title: localize("WILDPATH.SURFACE.Title")},
    content: `<p>${localize("WILDPATH.SURFACE.Hint")}</p>`
      + group("surface", id => `<select ${id} name="surface" autofocus>${options}</select>`)
      + group("size", id => `<input ${id} type="number" name="size" value="10" min="5" step="5" required>`)
      + group("rounds", id => `<input ${id} type="number" name="rounds" min="1" step="1">`, "WILDPATH.SURFACE.RoundsHint"),
    ok: {label: localize("WILDPATH.SURFACE.Start")}, rejectClose: false});
  if ( !answer ) return;
  const {surface, rounds, definition} = paintedSurface(answer);
  // No creature places it, so an unsaved Token in the middle of the Scene stands in for one: it has no range to keep.
  const {sceneRect: rect} = canvas.dimensions;
  const level = canvas.level ? {level: canvas.level.id, elevation: Number(canvas.level.elevation?.base) || 0} : {};
  const sourceToken = new Token({...canvas.grid.getTopLeftPoint({x: rect.x + (rect.width / 2), y: rect.y + (rect.height / 2)}),
    width: 1, height: 1, ...level}, {parent: scene});
  // Said once: a notice for every click piles up over the map and takes the next click.
  for ( let hint; ; hint = null ) {
    const placed = await placeFoundryArea({definition, sourceToken, hint});
    const result = placed && foundryAreaFootprint({definition, sourceToken, points: placed.points});
    // Esc, or the GM went to another Scene.
    if ( !result?.ok || (canvas.scene !== scene) ) return;
    const at = {sceneId: scene.id, topology: result.footprint.topology, fields: result.footprint.fields, level: level.level ?? null};
    if ( surface ) await game.wildpath.areas.paint({...at, surface, rounds, elevation: level.elevation ?? 0});
    else await game.wildpath.areas.unpaint(at);
  }
}

export function registerPaintSurface() {
  gmTool({name: "paintSurface", title: "WILDPATH.SURFACE.Title", icon: "fa-solid fa-fill-drip", run: () => askAndPaint(), when: surfacesOn});
}
