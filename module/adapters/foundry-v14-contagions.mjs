import {afflictionOf, afflictionRules, dueMoment, fightContagion, fightOf, stageReached} from "../helpers/contagions.mjs";
import {creaturesWithEffects} from "./foundry-v14-automation-dispatcher.mjs";
import {deadCreature} from "./foundry-v14-creature-tokens.mjs";
import {durationSeconds} from "../helpers/combat-timeline.mjs";
import {countedRollTotal} from "../helpers/rolls.mjs";

/**
 * Contagions and every other affliction on Foundry (helpers/contagions.mjs), run by the active GM: its incubation when it
 * is caught, its symptoms, timed saves and stages as those times come, and its fight after each Long Rest (Actor#rest, on
 * the client that rests).
 */

const stateOf = effect => effect.flags?.wildpath?.contagion ?? null;
/** The Exhaustion level that kills. */
const DEADLY_EXHAUSTION = 6;
const exhaustionOf = actor => [...(actor?.effects ?? [])].filter(effect => effect.system?.type === "exhaustion")
  .reduce((level, effect) => Math.max(level, Number(effect.system?.level) || 0), 0);

/** A creature's afflictions whose symptoms have started (the rules a Long Rest reads: holdsExhaustion, noRestHealing). */
export function startedContagions(actor) {
  return [...(actor?.effects ?? [])].filter(effect => afflictionOf(effect) && stateOf(effect)?.started).map(afflictionOf);
}

export function createFoundryContagions({game, logger=globalThis.console, roll=async formula => (await new Roll(formula).evaluate()).total, die=async () => {}}) {
  const isActiveGM = () => game.users?.activeGM?.id === game.user?.id;
  const now = () => Number(game.time?.worldTime) || 0;
  const rolled = async amount => ((typeof amount === "number") ? amount : amount ? roll(`${amount.number}d${amount.faces}`) : 0);
  /** Effects whose due times are being worked through: a clock moved on meanwhile is read as that goes on. */
  const working = new Set();

  /** `key` in chat, for the GMs and its creature's owners alone. */
  async function tell(effect, key) {
    const actor = effect.parent;
    const text = game.i18n?.format?.(`WILDPATH.AFFLICTION.${key}`, {name: actor?.name ?? "", affliction: effect.name ?? ""});
    if ( !text ) return;
    await globalThis.ChatMessage?.create?.({speaker: {alias: actor?.name ?? ""}, content: `<p>${globalThis.foundry?.utils?.escapeHTML?.(text) ?? text}</p>`,
      whisper: [...(game.users ?? [])].filter(user => user.isGM || actor?.testUserPermission?.(user, "OWNER")).map(user => user.id)});
  }

  /** It changes its creature's Exhaustion, which may kill it. */
  async function exhaust(effect, levels) {
    const actor = effect.parent, before = exhaustionOf(actor);
    await actor.toggleCondition("exhaustion", {levels});
    if ( (before < DEADLY_EXHAUSTION) && (exhaustionOf(actor) >= DEADLY_EXHAUSTION) ) await tell(effect, "Kills");
  }

  /** Its state is kept; what follows from it is the active GM's (onEffectUpdated). */
  async function keep(effect, state) {
    const id = effect.flags?.wildpath?.conditionEffect?.metadata?.contagion;
    await effect.setFlag("wildpath", "contagion", {...(id ? {id} : {}), ...state});
    return state;
  }

  /** What its onset or a stage does; the conditions it gave are kept, to go when it does. */
  async function suffer(effect, state, onset) {
    const actor = effect.parent;
    if ( onset.exhaustion ) await exhaust(effect, onset.exhaustion);
    const given = (onset.condition && !actor.statuses?.has?.(onset.condition)) ? await actor.toggleCondition(onset.condition) : null;
    return {...state, exhaustionGiven: (Number(state.exhaustionGiven) || 0) + (onset.exhaustion ?? 0),
      ...(given?.id ? {given: [...(state.given ?? []), given.id]} : {}), ...(onset.dies ? {dies: true} : {})};
  }

  /** Its symptoms start, at world time `at`. */
  async function start(effect, at=now()) {
    const affliction = afflictionOf(effect), onset = affliction.onset ?? {};
    // One that does nothing yet, from the moment it is caught, starts no symptoms.
    if ( affliction.incubation || Object.keys(onset).length ) await tell(effect, "Starts");
    const state = await suffer(effect, {...(stateOf(effect) ?? {}), started: true, stageAt: at, foughtAt: at}, onset);
    const buildUp = await rolled(onset.buildUp);
    return advance(effect, buildUp ? {...state, buildUp} : state, at, {reachedOnly: true});
  }

  /** Its next stage comes, at `at`, and any its build-up has reached already; with `reachedOnly` only those. */
  async function advance(effect, state, at, {reachedOnly=false}={}) {
    const affliction = afflictionOf(effect);
    for ( let next = !reachedOnly || stageReached(affliction, state); next; next = stageReached(affliction, state) ) {
      const index = Number(state.stage) || 0, stage = affliction.stages[index];
      state = await suffer(effect, {...state, stage: index + 1, stageAt: at, failures: 0,
        ...((stage.fight === undefined) ? {} : {successes: 0, dcMore: 0, foughtAt: at})}, stage);
    }
    return keep(effect, state);
  }

  /** It ends: its effect goes, and the Exhaustion it alone held (Cackle Fever's). */
  async function end(effect) {
    const actor = effect.parent;
    const given = Number(stateOf(effect)?.exhaustionGiven) || 0;
    const counted = fightOf(afflictionOf(effect), stateOf(effect))?.successes;
    await effect.delete({wildpath: {endedBy: "repeatSave"}});
    if ( counted && given && exhaustionOf(actor) ) await actor.toggleCondition("exhaustion", {levels: -given});
  }

  /** Its creature's save against it, at world time `at`, and what follows; its new state, or null once it has ended. */
  async function fightIt(effect, state, at) {
    const affliction = afflictionOf(effect), actor = effect.parent, fight = fightOf(affliction, state);
    const dc = fight.dc + (Number(state.dcMore) || 0);
    const total = countedRollTotal(await actor.rollTest?.({save: fight.ability, judged: true}));
    const success = total >= dc;
    const result = fightContagion(affliction, state, success, {exhaustionLevel: exhaustionOf(actor), margin: total - dc,
      adds: await rolled(fight.buildUp?.[success ? "success" : "failure"])});
    if ( result.exhaustion ) await exhaust(effect, result.exhaustion);
    if ( result.ended ) return void await end(effect);
    const next = {...result.state, foughtAt: at};
    return result.advances ? advance(effect, next, at) : keep(effect, next);
  }

  /** Caught: its incubation is rolled; with none, its symptoms start now. */
  async function onEffectCreated(effect) {
    const affliction = afflictionOf(effect);
    if ( !affliction || !isActiveGM() || stateOf(effect) ) return;
    const {incubation} = affliction;
    if ( !incubation ) return void await start(effect);
    const span = {value: incubation.value ?? await rolled(incubation), units: incubation.units ?? "days"};
    await keep(effect, {onsetAt: now() + durationSeconds(span), started: false, successes: 0});
  }

  /** What is due of one effect by now, in its order: its symptoms, each timed save and each timed stage. */
  async function catchUp(effect) {
    const key = effect.uuid ?? effect.id;
    if ( working.has(key) ) return;
    working.add(key);
    try {
      let state = stateOf(effect);
      while ( state ) {
        const due = dueMoment(afflictionOf(effect), state);
        // Ended meanwhile, or its creature is dead: nothing more comes of it.
        const gone = (effect.parent?.effects?.get && !effect.parent.effects.get(effect.id)) || (state.started && deadCreature(effect.parent));
        if ( !due || (due.at > now()) || gone ) return;
        state = (due.kind === "onset") ? await start(effect, due.at)
          : (due.kind === "stage") ? await advance(effect, state, due.at) : await fightIt(effect, state, due.at);
      }
    } finally {
      working.delete(key);
    }
  }

  /** As the world's time passes, what is due of every affliction comes. */
  async function onWorldTime() {
    if ( !isActiveGM() ) return;
    for ( const actor of creaturesWithEffects(game) ) for ( const effect of [...(actor.effects ?? [])] ) {
      if ( !afflictionOf(effect) || !stateOf(effect) ) continue;
      try { await catchUp(effect); } catch (error) { logger.warn("Wild Path | An affliction's course failed", error); }
    }
  }

  /** After a Long Rest: its creature's save against each affliction it suffers that is not saved against by the clock. */
  async function afterLongRest(actor) {
    for ( const effect of [...(actor?.effects ?? [])] ) {
      const state = stateOf(effect);
      const fight = state?.started ? fightOf(afflictionOf(effect), state) : null;
      if ( fight && !fight.every ) await fightIt(effect, state, now());
    }
  }

  /**
   * An affliction's state changed, on whichever client its save was rolled: the active GM gives its effect the rules it now
   * has (a player's client may not change an effect's rules), and its creature dies at a stage that kills.
   * shortcut: nothing that keeps a creature from an instant death (Death Ward) is asked; give the death by an Action if one must.
   */
  async function onEffectUpdated(effect, changed) {
    const told = changed?.flags?.wildpath?.contagion;
    const affliction = told && isActiveGM() ? afflictionOf(effect) : null;
    if ( !affliction ) return;
    const rules = afflictionRules(affliction, stateOf(effect) ?? {}, effect.flags?.wildpath?.conditionEffect?.definition?.ruleElements ?? []);
    if ( rules && (JSON.stringify(rules) !== JSON.stringify(effect.system?.ruleElements ?? [])) ) await effect.update({"system.ruleElements": rules});
    if ( (told.dies === true) && !deadCreature(effect.parent) ) {
      await die(effect.parent);
      await tell(effect, "Kills");
    }
  }

  /**
   * An affliction gone, however it ended: the conditions it gave go with it (not when it only moved to a possessed body).
   * One that `endsWith` a condition (Sight Rot's Blinded): magic ending that (Heal, Lesser Restoration) ends it. A Blinded
   * whose own time ran out (a spell's minute, deleted by V14's expiry) is no cure: Sight Rot keeps its creature Blinded
   * instead. Nor is one deleted as no ending (`{wildpath: {ended: false}}`: a rollback, or moved to a possessed body).
   */
  async function onEffectDeleted(effect, options) {
    if ( !isActiveGM() ) return;
    const actor = effect.parent, type = effect.system?.type;
    if ( afflictionOf(effect) && ((options?.wildpath?.ended !== false) || options.wildpath.rollback) ) {
      const given = (stateOf(effect)?.given ?? []).filter(id => actor?.effects?.get?.(id));
      if ( given.length ) await actor.deleteEmbeddedDocuments("ActiveEffect", given, {wildpath: {ended: false}});
    }
    if ( !type ) return;
    const ranOut = (Number(effect.duration?.remaining) <= 0) || (options?.wildpath?.ended === false);
    for ( const other of [...(actor?.effects ?? [])] ) {
      if ( (afflictionOf(other)?.endsWith !== type) || !stateOf(other)?.started ) continue;
      if ( !ranOut ) await other.delete();
      else if ( ![...actor.effects].some(entry => (entry.id !== effect.id) && (entry.system?.type === type)) ) {
        const again = await actor.toggleCondition(type);
        if ( again?.id ) await other.setFlag("wildpath", "contagion", {...stateOf(other), given: [...(stateOf(other).given ?? []), again.id]});
      }
    }
  }

  return {onEffectCreated, onEffectUpdated, onWorldTime, afterLongRest, onEffectDeleted};
}
