/**
 * Combat sounds: what floats over a creature (floating-text.mts) is heard too, on the clients that see it float. So a
 * hidden creature or a card a player may not see stays silent for them. The GM picks the files; none ship with the system.
 */

import {DAMAGE_TYPES, damageTypeLabel} from "../helpers/damage-type-label.mjs";

type Data = Record<string, any>;
const globals = globalThis as unknown as {game: Data; foundry: Data};
/** The setting's shape: the files of each cue, one of them picked at random each time. */
type Sounds = Record<string, string[]>;

/** What sounds, as it floats; a damage type with no file of its own sounds as `damage`. */
export const SOUND_CUES: readonly string[] = ["damage", "critical", "miss", "saved", "healing", ...DAMAGE_TYPES.map(type => `damage-${type}`)];
/** One moment is one sound: an area hurting eight creatures is heard once. */
const TOGETHER_MS = 250;
const played = new Map<string, number>();

/** Play the first of `cues` that has files, unless this player turned combat sounds off or just heard it. */
export function playCue(cues: readonly string[], {now=Date.now(), random=Math.random}: {now?: number; random?: () => number} = {}) {
  const settings = globals.game.settings;
  if ( !settings?.get("wildpath", "hearCombatSounds") ) return;
  const sounds = settings.get("wildpath", "combatSounds") as Sounds;
  const cue = cues.find(entry => sounds[entry]?.length);
  if ( !cue || (now - (played.get(cue) ?? -Infinity) < TOGETHER_MS) ) return;
  played.set(cue, now);
  playFile(sounds[cue]![Math.floor(random() * sounds[cue]!.length)]!);
}

/** At Foundry's Interface volume, on this client alone. */
function playFile(src: string) {
  void globals.foundry.audio.AudioHelper.play({src, channel: "interface", volume: 1, autoplay: true}, false);
}

/** The form's fields (`damage.0`, `damage.1`) as the setting: each cue's files, blanks dropped. */
export function soundsFromForm(fields: Data): Sounds {
  const sounds: Sounds = {};
  for ( const cue of SOUND_CUES ) {
    const files = Object.entries(fields).filter(([name, src]) => name.startsWith(`${cue}.`) && src).map(([, src]) => String(src));
    if ( files.length ) sounds[cue] = files;
  }
  return sounds;
}

/** The two settings, and the GM's menu to pick the files. Called in `ready`, once Foundry's application classes exist. */
export function registerCombatSounds() {
  const {settings, i18n} = globals.game;
  settings.register("wildpath", "combatSounds", {scope: "world", config: false, type: Object, default: {}});
  settings.register("wildpath", "hearCombatSounds", {name: "WILDPATH.SOUNDS.Hear", hint: "WILDPATH.SOUNDS.HearHint", scope: "client",
    config: true, type: Boolean, default: true});
  const {ApplicationV2, HandlebarsApplicationMixin} = globals.foundry.applications.api;

  class WildPathCombatSounds extends HandlebarsApplicationMixin(ApplicationV2) {
    static DEFAULT_OPTIONS = {
      id: "wildpath-combat-sounds",
      tag: "form",
      classes: ["wildpath", "combat-sounds", "themed", "theme-light"],
      window: {title: "WILDPATH.SOUNDS.Title", resizable: true, contentClasses: ["standard-form"]},
      position: {width: 520, height: 640},
      form: {submitOnChange: true, closeOnSubmit: false, handler: WildPathCombatSounds.#onSubmit},
      actions: {play: WildPathCombatSounds.#onPlay}
    };

    static PARTS = {body: {template: "systems/wildpath/templates/apps/combat-sounds.hbs", scrollable: [""]}};

    async _prepareContext() {
      const sounds = settings.get("wildpath", "combatSounds") as Sounds;
      return {cues: SOUND_CUES.map(cue => {
        const type = cue.startsWith("damage-") ? cue.slice(7) : null;
        // One empty field more than its files, to add another.
        return {cue, label: type ? damageTypeLabel(type, i18n) : i18n.localize(`WILDPATH.SOUNDS.Cue.${cue}`),
          files: [...(sounds[cue] ?? []), ""].map((src, index) => ({name: `${cue}.${index}`, src}))};
      })};
    }

    static async #onSubmit(this: {render(): Promise<unknown>}, _event: unknown, _form: unknown, formData: {object: Data}) {
      await settings.set("wildpath", "combatSounds", soundsFromForm(formData.object));
      await this.render();
    }

    static #onPlay(_event: unknown, button: HTMLElement) {
      if ( button.dataset.src ) playFile(button.dataset.src);
    }
  }

  settings.registerMenu("wildpath", "combatSoundFiles", {name: "WILDPATH.SOUNDS.Title", label: "WILDPATH.SOUNDS.Open",
    hint: "WILDPATH.SOUNDS.MenuHint", icon: "fa-solid fa-volume-high", type: WildPathCombatSounds, restricted: true});
}
