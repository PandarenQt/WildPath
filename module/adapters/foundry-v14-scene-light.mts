import {gmNotice} from "../helpers/gm-notice.mjs";

interface SceneLike {
  uuid: string; tokenVision?: boolean;
  environment?: {darknessLevel?: number; globalLight?: {enabled?: boolean}};
  lights?: Iterable<unknown>;
  tokens?: Iterable<{light?: {bright?: number; dim?: number}}>;
}

const told = new Set<string>();

/**
 * Tells the GM, once per Scene and session, that nothing lights a Scene whose Tokens' vision counts: Foundry makes a new one
 * so, by day too, and a player then sees black around their own space. One made dark (its Darkness Level), or with any
 * light of its own or on a Token, is lit as its GM means it.
 */
export function warnUnlitScene(scene: SceneLike | null): void {
  if ( !scene?.tokenVision || told.has(scene.uuid) || !(globalThis as {game?: {user?: {isGM?: boolean}}}).game?.user?.isGM ) return;
  const {darknessLevel, globalLight} = scene.environment ?? {};
  if ( darknessLevel || globalLight?.enabled || [...(scene.lights ?? [])].length
    || [...(scene.tokens ?? [])].some(({light}) => (light?.bright ?? 0) || (light?.dim ?? 0)) ) return;
  told.add(scene.uuid);
  gmNotice("WILDPATH.NOTICE.SceneUnlit");
}
