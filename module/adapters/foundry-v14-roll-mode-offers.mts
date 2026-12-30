/**
 * The roll-mode offers of a roll made from the sheet (Q72: Restore Balance and what else has `rollModeOffer`), asked before
 * its d20 as an Action's are: the same options (withRollModeOffers), asked by the same step (the pipeline's rollModeCancel).
 * A sheet roll has no Action whose authority could ask, so its client asks the active GM's through the user query
 * `wildpath.rollModeOffer`. That client finds the options, asks each decider (the roller, a bearer's player, itself), pays
 * at once and answers with the d20's mode and what changed it. So only a decider's own client is told what was offered.
 * Without an active GM nothing is offered. shortcut: a roll whose prompt is closed after an offer was taken gives nothing
 * back; upgrade if closing it turns out to be common.
 */
import {combineRollModes} from "../helpers/rolls.mjs";
import {decideRollModeOffer} from "../resolvers/action-pipeline-resolver.mjs";
import {commitActorResourceMutationPlan} from "../resolvers/resource-resolver.mjs";
import {serializeActorWrite} from "../resolvers/target-mutation-commit-resolver.mjs";

export const ROLL_MODE_QUERY = "wildpath.rollModeOffer";
/** How long another's answer is waited for, the GM's too; without one the roll keeps its mode. */
const ANSWER_MS = 120000;
/** After this long the roller is told what the roll waits for. */
const WAIT_NOTE_MS = 2000;

type Data = Record<string, any>;
// Typed loosely: its JavaScript defaults would otherwise narrow what it takes.
const decideOffer = decideRollModeOffer as unknown as (options: Data) => Promise<ChangedMode | null>;
/** A sheet roll about to be made: its Token, its test and the mode of each of its sources. */
export interface SheetRoll {tokenUuid: string; ability: string | null; skill: string | null; save: string | null; modes: string[];
  /** It answers the GM's roll request, so something hangs on it (withRollModeOffers' `idle`). */
  asked?: boolean}
export interface ChangedMode {mode: string; changed: {mode: string; name: string}[]}

export function createRollModeOffers({game, logger = console, fromUuid, optionsFor, prompt, close = () => {}, paid = () => {}, notify = () => {}}: {game: Data; logger?: Pick<Console, "warn">;
  fromUuid: (uuid: string) => unknown;
  /** The offer for a roll of `token`'s creature (withRollModeOffers), or null. */
  optionsFor: (token: Data, roll: SheetRoll) => Data | null;
  /** One choice request asked on this client: its value, null when closed. */
  prompt: (request: Data) => Promise<unknown>;
  /** Closes that question here, once its answer is no longer waited for. */
  close?: (request: Data) => void;
  paid?: (payer: Data, plan: Data) => void; notify?: () => void}) {

  let prompting = false;
  async function answerHere(request: Data) {
    prompting = true;
    try { return await prompt(request); }
    finally { prompting = false; }
  }

  /** Asked here for a roll made elsewhere, which waits no longer than this. */
  async function answerInTime(request: Data) {
    let late;
    try { return await Promise.race([answerHere(request), new Promise(resolve => { late = setTimeout(() => { close(request); resolve(null); }, ANSWER_MS); })]); }
    finally { clearTimeout(late); }
  }

  /** The request's answer from whoever decides it: the roller's user, a bearer's player who is here, else this GM. */
  async function answerOf(request: Data, roller: Data) {
    const {kind, userIds = null} = request.authority ?? {};
    const decider = userIds ? userIds.map((id: string) => game.users.get(id)).find((user: Data | undefined) => user?.active && !user.isGM)
      : (kind === "gm") ? null : roller;
    if ( roller.id === game.user.id ) {
      if ( !decider || (decider.id === roller.id) ) return answerHere(request);
    } else if ( !decider || (decider.id === game.user.id) ) return answerInTime(request);
    return decider.query(ROLL_MODE_QUERY, {request}, {timeout: ANSWER_MS}).catch(() => null);
  }

  /** Pay the option, planned again from what its payer holds now; false when it can no longer be used. */
  async function pay(value: unknown, find: () => Data[]) {
    const payerRef = find().find(option => option.value === value)?.payerRef;
    const payer = payerRef ? fromUuid(payerRef) as Data | null : null;
    if ( !payer ) return false;
    try {
      const plan = await serializeActorWrite(payer, async () => {
        const option = find().find(entry => entry.value === value);
        if ( !option || (option.plan && !(await commitActorResourceMutationPlan(payer as any, option.plan))) ) throw new Error(`${value} can no longer be paid.`);
        return option.plan ?? null;
      }) as Data | null;
      if ( plan ) paid(payer, plan);
      return true;
    } catch (error) {
      logger.warn("Wild Path | A feature used before a roll could not be paid, so the roll keeps its mode", error);
      return false;
    }
  }

  /** The active GM's part, for `roller`, a user who owns the creature. */
  async function decide(roll: SheetRoll, roller: Data): Promise<ChangedMode | null> {
    const token = fromUuid(String(roll.tokenUuid)) as Data | null;
    if ( !token?.actor?.testUserPermission?.(roller, "OWNER") ) return null;
    const offer = optionsFor(token, roll);
    if ( !offer ) return null;
    const modes = (roll.modes ?? []).map(String);
    return decideOffer({id: `sheet-roll:${globalThis.crypto.randomUUID()}`, offer, mode: combineRollModes(modes), sources: modes,
      roll: {kind: roll.save ? "save" : "check", ability: roll.save ?? roll.skill ?? roll.ability},
      ask: async (request: Data) => {
        // A feature set to Always is used without asking.
        const answer = (request.payload?.automatic ?? await answerOf(request, roller)) as Data | string | null;
        const value = (answer as Data | null)?.choices?.[request.payload?.id] ?? answer;
        return (await pay(value, () => optionsFor(token, roll)?.options ?? [])) ? value : "keep";
      }});
  }

  return {
    /** On the rolling client: how `token`'s roll is changed before its d20, or null. */
    async offer({token, ...roll}: Omit<SheetRoll, "tokenUuid"> & {token: Data}): Promise<ChangedMode | null> {
      const gm = game.users?.activeGM;
      if ( !gm || !token?.uuid ) return null;
      const data = {...roll, tokenUuid: token.uuid};
      if ( gm.id === game.user.id ) return decide(data, game.user);
      const note = setTimeout(() => { if ( !prompting ) notify(); }, WAIT_NOTE_MS);
      // Foundry never settles a query whose recipient disconnected, so the roll goes on when that GM leaves.
      const {Hooks} = globalThis as Data;
      let left = 0;
      const gone = new Promise<null>(resolve => { left = Hooks?.on("userConnected", (user: Data, connected: boolean) => {
        if ( (user.id === gm.id) && !connected ) resolve(null);
      }); });
      try { return (await Promise.race([gm.query(ROLL_MODE_QUERY, data, {}), gone])) ?? null; }
      catch (error) {
        logger.warn("Wild Path | The GM's client did not answer before a roll, so nothing is offered on it", error);
        return null;
      } finally {
        clearTimeout(note);
        Hooks?.off("userConnected", left);
      }
    },
    /** The query, on either end: the active GM's client decides a roll, a decider's client asks what a GM's sends. */
    async handleQuery(data: Data, {user}: {user: Data}) {
      if ( data?.request ) return user?.isGM ? answerInTime(data.request) : null;
      return (game.users?.activeGM?.id === game.user.id) ? decide(data as SheetRoll, user) : null;
    }
  };
}
