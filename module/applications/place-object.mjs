import {objectActorData} from "../adapters/foundry-v14-persistent-areas.mjs";
import {format, gmTool, localize} from "./gm-tool.mjs";

/**
 * Placing a breakable object (a door, a chest; 2026-12-28): a GM tool among the Token controls. Its material sets its AC and
 * its size its Hit Points (2024, "Breaking Objects"), unless the GM types them. It is an object Actor like a wall's section
 * (`objectActorData`), so attacks and Deal Damage work on it.
 */

/** AC by material. */
export const OBJECT_AC = Object.freeze({cloth: 11, crystal: 13, wood: 15, stone: 17, iron: 19, mithral: 21, adamantine: 23});
/** Hit Points by size, fragile then resilient, and the Token's width in squares. */
export const OBJECT_SIZES = Object.freeze({tiny: {hp: [2, 5], width: 0.5}, small: {hp: [3, 10], width: 1},
  medium: {hp: [4, 18], width: 1}, large: {hp: [5, 27], width: 2}});

/** Its lock (`flags.wildpath.lock`: foundry-v14-locks.mts), or null when the GM gives it none: a DC, a key's name or a seal. */
function lockData({pickDC, forceDC, key, sealed, sealBonus}) {
  const typed = value => (Number(value) >= 1) ? Math.floor(Number(value)) : null;
  const [pick, force, bonus, named] = [typed(pickDC), typed(forceDC), typed(sealBonus), String(key ?? "").trim()];
  if ( !pick && !force && !named && !sealed ) return null;
  return {...(pick ? {pickDC: pick} : {}), ...(force ? {forceDC: force} : {}), ...(named ? {key: named} : {}),
    ...(sealed ? {seal: bonus ? {bonus} : {}} : {})};
}

/** The Actor of the object the GM's `answer` describes. Its Token leaves the Scene when it breaks, unless it holds gear. */
export function placedObjectData({name, material="wood", size="medium", resilient=true, ac, hp, ...answer}={}) {
  const typed = value => (Number(value) >= 1) ? Math.floor(Number(value)) : null;
  const {hp: points, width} = OBJECT_SIZES[size];
  const data = objectActorData({ac: typed(ac) ?? OBJECT_AC[material], hp: typed(hp) ?? points[resilient ? 1 : 0],
    ruleElements: [{schemaVersion: 1, id: "object-immunity", type: "GrantImmunity", data: {damageTypes: ["poison", "psychic"]}}]}, name);
  const lock = lockData(answer);
  return {...data, ...(lock ? {flags: {wildpath: {lock}}} : {}), prototypeToken: {...data.prototypeToken, name, appendNumber: false, width, height: width, flags: {wildpath: {leavesAtDeath: true}}}};
}

/**
 * The Actors folder placed objects are made in, so the GM can delete them together: the one flagged `objects`, whatever it
 * is called now, else one of that name (made before the flag, which it gets), else a new one.
 */
async function objectsFolder(game, Folder) {
  const name = localize("WILDPATH.OBJECT.Folder");
  const flags = {wildpath: {objects: true}};
  const find = test => game?.folders?.find(folder => (folder.type === "Actor") && test(folder));
  const flagged = find(folder => folder.flags?.wildpath?.objects);
  if ( flagged ) return flagged;
  const named = find(folder => folder.name === name);
  if ( !named ) return Folder?.create({name, type: "Actor", flags});
  await named.update({flags});
  return named;
}

/** Ask the GM what object, and put it in the middle of the view. */
export async function askAndPlace({canvas=globalThis.canvas, ui=globalThis.ui, game=globalThis.game,
  Actor=globalThis.CONFIG?.Actor?.documentClass, Folder=globalThis.CONFIG?.Folder?.documentClass}={}) {
  const {DialogV2} = globalThis.foundry.applications.api;
  if ( !canvas?.scene ) return void ui.notifications.warn(localize("WILDPATH.OBJECT.NoScene"));
  const group = (key, field, prefix="WILDPATH.OBJECT.") => `<div class="form-group"><label for="wildpath-object-${key}">${localize(`${prefix}${key}`)}</label>
    <div class="form-fields">${field(`id="wildpath-object-${key}"`)}</div></div>`;
  const select = (key, entries, chosen, text) => group(key, id => `<select ${id} name="${key}">${entries.map(([value, entry]) =>
    `<option value="${value}"${value === chosen ? " selected" : ""}>${format(`WILDPATH.OBJECT.${text}`, {name: localize(`WILDPATH.OBJECT.${value}`), ...entry})}</option>`).join("")}</select>`);
  const number = (key, prefix) => group(key, id => `<input ${id} type="number" name="${key}" min="1" step="1">`, prefix);
  const answer = await DialogV2.input({classes: ["wildpath", "themed", "theme-light"], position: {width: 500}, window: {title: localize("WILDPATH.OBJECT.Title")},
    content: `<p>${localize("WILDPATH.OBJECT.Hint")}</p>`
      + group("name", id => `<input ${id} type="text" name="name" value="${localize("WILDPATH.OBJECT.Door")}" required autofocus>`)
      + select("material", Object.entries(OBJECT_AC).map(([key, ac]) => [key, {ac}]), "wood", "MaterialRow")
      + select("size", Object.entries(OBJECT_SIZES).map(([key, {hp}]) => [key, {fragile: hp[0], resilient: hp[1]}]), "medium", "SizeRow")
      + group("resilient", id => `<input ${id} type="checkbox" name="resilient" checked>`) + number("ac") + number("hp")
      + `<fieldset><legend>${localize("WILDPATH.LOCK.Legend")}</legend><p class="hint">${localize("WILDPATH.LOCK.Hint")}</p>`
      + number("pickDC", "WILDPATH.LOCK.") + number("forceDC", "WILDPATH.LOCK.") + group("key", id => `<input ${id} type="text" name="key">`, "WILDPATH.LOCK.")
      + group("sealed", id => `<input ${id} type="checkbox" name="sealed">`, "WILDPATH.LOCK.") + number("sealBonus", "WILDPATH.LOCK.") + "</fieldset>",
    ok: {label: localize("WILDPATH.OBJECT.Place")}, rejectClose: false});
  if ( !answer ) return;
  const folder = await objectsFolder(game, Folder);
  const actor = await Actor.create({...placedObjectData({...answer, name: String(answer.name ?? "").trim() || localize("WILDPATH.OBJECT.Door")}),
    folder: folder?.id ?? null});
  if ( !actor ) return;
  // The view's middle is the stage's pivot; the Scene as it is now, as the dialog doesn't stop the GM changing it.
  const {x, y} = canvas.grid.getTopLeftPoint({x: canvas.stage.pivot.x, y: canvas.stage.pivot.y});
  const token = await actor.getTokenDocument({x, y, ...(canvas.level ? {level: canvas.level.id, elevation: canvas.level.elevation.base} : {})}, {parent: canvas.scene});
  // Each has an Actor of its own, so Foundry would number every one "Door (1)": only a second Door has a number.
  const taken = new Set([...(canvas.scene.tokens ?? [])].map(each => each.name));
  const data = token.toObject();
  let name = data.name;
  for ( let next = 2; taken.has(name); next++ ) name = `${data.name} (${next})`;
  await canvas.scene.createEmbeddedDocuments("Token", [{...data, name}]);
}

export function registerPlaceObject() {
  gmTool({name: "placeObject", title: "WILDPATH.OBJECT.Title", icon: "fa-solid fa-door-closed", run: () => askAndPlace()});
}
