/**
 * The user's own targets once an Action is done (`Item#use`): let go, so the next Action asks again and never strikes a
 * creature left over from the last one, unless its user keeps them (the `keepTargets` client setting).
 */
import {alliedTokens} from "./foundry-v14-auras.mjs";

type TokenDocument = NonNullable<Parameters<typeof alliedTokens>[0]>;
interface TargetToken {document: unknown; setTarget(targeted: boolean, options: {releaseOthers: boolean}): void}
interface Globals {game?: {user?: {targets?: {has(token: unknown): boolean} | null} | null; settings?: {get(scope: string, key: string): unknown}}}

function keepsTargets(game: Globals["game"]) {
  try { return game?.settings?.get("wildpath", "keepTargets") === true; } catch ( _error ) { return false; }
}

/**
 * Let go of what this user still targets of `aimed`, the Tokens clicked for an Action, and `used`, those chosen before it that it was used on.
 * With `keepTargets` only a friend or `sourceToken` itself of the `aimed` is: the next attack would strike it at once.
 */
export function letGoOfTargets({aimed = [], used = [], sourceToken = null}: {aimed?: Iterable<TargetToken>; used?: Iterable<TargetToken>; sourceToken?: unknown}) {
  const {game} = globalThis as unknown as Globals;
  const kept = keepsTargets(game);
  for ( const token of new Set(kept ? aimed : [...aimed, ...used]) ) {
    if ( !game?.user?.targets?.has(token) ) continue;
    if ( kept && (token.document !== sourceToken) && !alliedTokens(sourceToken as TokenDocument, token.document as TokenDocument) ) continue;
    token.setTarget(false, {releaseOthers: false});
  }
}
