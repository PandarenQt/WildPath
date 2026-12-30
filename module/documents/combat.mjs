import {chaseTurnEnded} from "../applications/chases.mjs";
import {actionUnavailableReason} from "../helpers/action-bar-context.mjs";
import {inFight, turnPlace} from "../adapters/foundry-v14-creature-tokens.mjs";
import {behindRunning, goNext, leadOf, stillToAct, turnActors} from "../adapters/foundry-v14-turn-groups.mjs";
import {eligibleTargetInRange} from "../adapters/foundry-v14-auras.mjs";
import {placeContext} from "../adapters/foundry-v14-senses.mjs";
import {isUnnamed} from "../helpers/entity-refs.mjs";
import {noticeText} from "../helpers/gm-notice.mjs";
import {reactionPolicyOf} from "../helpers/automation-events.mjs";
import {isUsingAction} from "../helpers/actions-in-use.mjs";
import {getCombatTurnStartLifecycleEvents, heldTurn, turnKeyOf} from "../helpers/combat.mjs";
import {controllersOfToken} from "../helpers/related-creatures.mjs";
import {executeEffectLifecycleCommit} from "../resolvers/effect-lifecycle-commit-resolver.mjs";

const FoundryCombatDocument = globalThis.foundry?.documents?.Combat ?? globalThis.Combat;

const ROLL_QUERY = "wildpath.rollInitiative";
const TURN_WORK_QUERY = "wildpath.turnWork";
const GO_NEXT_QUERY = "wildpath.goNext";
/**
 * Whether the server lets `user` write a Combatant. It judges an unlinked Token's by its world Actor (its `Combatant` loads
 * `db.Actor.get(actorId)`), so it refuses a player's for their own summon, a Token of the GM's Actor, though `isOwner` holds.
 */
const mayWrite = ({token}, user) => user.isGM || (token?.actorLink !== false) || (token.baseActor?.testUserPermission(user, "OWNER") === true);
/** How long the last turn's work may run before whoever passes the turn is told it waits for it. */
const TURN_WORK_NOTICE_MS = 1000;
/** Foundry never answers a query whose GM has left, so another client's wait for the GM's turn work ends here. */
const TURN_WORK_TIMEOUT_MS = 60_000;

/** Who is Surprised is settled before the first roll of a fight (adapters/foundry-v14-fights.mts). */
const beforeInitiative = combat => globalThis.game?.wildpath?.fights?.beforeInitiative?.(combat);

const sharedTurns = () => globalThis.game?.settings?.get?.("wildpath", "sharedTurns") === true;

/**
 * Combat document subclass for WildPath's managed turn-start automation.
 */
export default class WildPathCombat extends FoundryCombatDocument {

  /** Set while the ending creature's Actions are offered, so a second click meanwhile does not advance twice. */
  #offering = false;

  /** The turn ends and starts still running on this client (only the active GM's has any). */
  #turnWork = null;

  /** The last change of the order asked of this client (only the active GM's has any) or advance it made, written or refused: each change is judged on what the one before left. */
  #ordered = Promise.resolve();

  /** The turn (turnKeyOf) a change of the order was judged on, where the server had an End Turn before it: that change is taken back. */
  #overtaken = null;

  /** Set while a press waits for that work, so a second one meanwhile does not advance twice. */
  #waiting = false;

  /**
   * A controlled mount goes just before its rider (the Combatant `flags.wildpath.before` names), so it takes the rider's
   * place against everyone else, tied with that rider or not. One whose initiative is no longer beside it stands by its own.
   * A creature that took another's place in the order goes by that place (turnPlace).
   * Foundry passes this unbound.
   * @override
   */
  _sortCombatants(a, b) {
    const [x, y] = [a, b].map(leadOf);
    if ( x === y ) return super._sortCombatants(a, b);
    const [first, second] = [x, y].map(turnPlace);
    return ((first.id === second.id) && (first.initiative === second.initiative)) ? super._sortCombatants({id: x.id}, {id: y.id})
      : super._sortCombatants(first, second);
  }

  /**
   * Foundry does not wait for this, so its work is kept for the next advance to wait for (`#turnSettled`).
   * @override
   */
  _manageTurnEvents() {
    const work = super._manageTurnEvents();
    this.#turnWork = Promise.allSettled([this.#turnWork, work]);
    return work;
  }

  /**
   * Shared turns: the Combatant `id` goes before the rest of its group still to come this round (goNext), for this client's
   * user; the active GM's client judges it and writes it, as a player may not write another's Combatant. Whether it did. No
   * turn begins or ends by it. Every refusal reads the same, as its reason could tell of a hidden creature.
   */
  async goNext(id) {
    return this.#askOrder(id, false);
  }

  /**
   * Shared turns: the Combatant `id` takes its turn now, before the creature on its turn, which has done nothing on it yet
   * (goNext's `now`); asked and judged as goNext. That creature's turn does not end: it goes on after, with no second start (`_onStartTurn`).
   */
  async takeTurn(id) {
    return this.#askOrder(id, true);
  }

  async #askOrder(id, now) {
    const gm = globalThis.game.users?.activeGM ?? null;
    // Whose turn it takes: asked twice, the second does not take over from the first.
    const turn = now ? turnKeyOf(this) : null;
    const done = gm?.isSelf ? await this.#changeOrder(id, globalThis.game.user, turn)
      : gm ? await gm.query(GO_NEXT_QUERY, {combatId: this.id, id, turn}, {timeout: TURN_WORK_TIMEOUT_MS}).catch(() => false) : false;
    const refused = !gm ? "GoNextNeedsGM" : now ? "TakeTurnRefused" : "GoNextRefused";
    if ( !done ) globalThis.ui?.notifications?.warn?.(globalThis.game.i18n.localize(`WILDPATH.COMBAT.${refused}`));
    return done;
  }

  /**
   * `turn`: the turn to take over (turnKeyOf), null to go next. That turn's start runs first; whoever asked is told no after
   * the timeout, so nothing is taken over later than that. An advance waits for the write, and for the start of the turn taken
   * (`#turnSettled`), as Foundry writes the running turn's place with it.
   * Where the server has an End Turn just before this, the turn it was judged on has ended: every client leaves the turn where that
   * put it (`_onUpdateDescendantDocuments`), and the places are given back here, before anybody may advance (one it has just after: `_onUpdate`).
   */
  async #changeOrder(id, user, turn) {
    const asked = Date.now();
    if ( turn ) await this.#turnWork;
    const acting = () => turnActors(this).some(actor => isUsingAction(actor) || globalThis.game.wildpath?.multiplayer?.coordinator?.isActing?.(actor));
    const written = this.#ordered.then(async () => {
      if ( !sharedTurns() ) return false;
      if ( turn && ((turnKeyOf(this) !== turn) || ((Date.now() - asked) >= TURN_WORK_TIMEOUT_MS) || acting()) ) return false;
      const updates = goNext(this, id, user, {now: Boolean(turn)});
      if ( !updates ) return false;
      const places = updates.map(({_id}) => ({_id, "flags.wildpath.turnPlace": null, "flags.wildpath.turnHeld": 0,
        ...Object.fromEntries(["turnPlace", "turnHeld"].flatMap(key => {
          const value = this.combatants.get(_id).flags?.wildpath?.[key];
          return value ? [[`flags.wildpath.${key}`, value]] : [];
        }))}));
      const orderOf = turnKeyOf(this);
      this.#overtaken = null; // an earlier change's: stepped back to, the same turn may come again
      // V14 keeps the turn on its Combatant, unless told the place it stays at: then on whoever stands there now.
      await this.updateEmbeddedDocuments("Combatant", updates, {turnEvents: false, ...(turn ? {combatTurn: this.turn} : {}), wildpath: {orderOf, ...(turn ? {turnTaken: true} : {})}});
      if ( this.#overtaken !== orderOf ) return true;
      await this.updateEmbeddedDocuments("Combatant", places, {turnEvents: false});
      return false;
    });
    this.#ordered = written.catch(() => {});
    const begun = written.then(done => ((done && turn) ? this.#beginTurn(this.combatant) : null))
      .catch(error => console.warn("Wild Path | A change of the turn order failed", error));
    this.#turnWork = Promise.allSettled([this.#turnWork, begun]);
    return written;
  }

  /**
   * `tokens` join this fight, each with an Initiative roll, on the active GM's client; one in it already is left alone. The
   * running turn stays where it is (V14 keeps it on its Combatant), and an advance waits for this, as Foundry writes the turn's
   * place with it (`#turnSettled`).
   */
  async join(tokens) {
    const placed = this.#ordered.then(() => {
      const entering = tokens.filter(token => !inFight(token, this));
      return entering.length ? this.createEmbeddedDocuments("Combatant", entering.map(({id, parent, actorId, hidden}) =>
        ({tokenId: id, sceneId: parent.id, actorId, hidden}))) : [];
    });
    this.#ordered = placed.catch(() => {});
    const rolled = placed.then(combatants => this.#rollFor(combatants));
    this.#turnWork = Promise.allSettled([this.#turnWork, rolled]);
    return rolled;
  }

  /**
   * Rolls each one's Initiative where it is rolled as a rule: a connected player's on their client, the rest here. So is a
   * player's summon, whose number their client may not write (mayWrite).
   */
  async #rollFor(combatants) {
    const rollers = Map.groupBy([...combatants].filter(({initiative}) => !Number.isFinite(initiative)), combatant => combatant.players?.find(user => user.active && mayWrite(combatant, user)) ?? null);
    await Promise.all([...rollers].map(([user, theirs]) => {
      const ids = theirs.map(({id}) => id);
      // One whose player has gone or takes longer stays without Initiative, to roll from the tracker.
      return user ? user.query(ROLL_QUERY, {combatId: this.id, ids}, {timeout: TURN_WORK_TIMEOUT_MS}).catch(() => false) : this.rollInitiative(ids);
    }));
  }

  /**
   * Lets the active GM's client have a player roll for their own creatures (`#rollFor`), and a player have it roll for those
   * of theirs only a GM may write (`rollInitiative`).
   */
  static registerRollQuery() {
    CONFIG.queries[ROLL_QUERY] = async ({combatId, ids, formula=null}={}, {user}={}) => {
      const combat = game.combats.get(combatId);
      if ( user?.isGM ) await combat?.rollInitiative(ids);
      else if ( combat && user && Array.isArray(ids) && game.users?.activeGM?.isSelf ) {
        const theirs = ids.filter(id => combat.combatants.get(id)?.testUserPermission(user, "OWNER"));
        if ( theirs.length ) await combat.rollInitiative(theirs, (typeof formula === "string") ? {formula} : {});
      }
      return true;
    };
  }

  /** The running turn's start where Foundry runs none, as it runs one only when it advances the turn itself. */
  async #beginTurn(combatant) {
    const context = {round: this.round, turn: this.turn, skipped: false};
    await this._onStartTurn(combatant, context);
    await this._clearMovementHistoryOnStartTurn(combatant, context);
    await globalThis.foundry.documents.ActiveEffect.registry.refresh("turnStart", {...context, combat: this});
  }

  /**
   * A turn taken over changes hands by a Combatant's write, for which Foundry tells no hook of the turn and plays no sound:
   * every client does here what Foundry's `_onUpdate` does as a turn passes. A change of the order judged on a turn that has ended
   * by now (`#changeOrder`) moves no turn.
   * @override
   */
  _onUpdateDescendantDocuments(parent, collection, documents, changes, options, userId) {
    const previous = {...this.current};
    const {orderOf=null, turnStays, initiativeRolled} = ((collection === "combatants") && options.wildpath) || {};
    const late = (orderOf !== null) && (orderOf !== turnKeyOf(this));
    if ( late ) this.#overtaken = orderOf;
    // Those still to come before an Initiative was changed; one rolled only now joins where it stands.
    const coming = changes?.some(change => "initiative" in change) ? this.turns.slice(this.turn + 1).filter(({id}) => !initiativeRolled?.[id]) : [];
    if ( turnStays || late ) this.#keepTurn(options);
    super._onUpdateDescendantDocuments(parent, collection, documents, changes, options, userId);
    if ( coming.length ) this.#passNobody(coming);
    if ( (collection !== "combatants") || !options.wildpath?.turnTaken || late ) return;
    this.updateCombatantActors();
    Hooks.callAll("updateCombat", this, {_id: this.id, turn: this.turn}, options, userId);
    Hooks.callAll("combatTurnChange", this, previous, this.current);
    if ( !this.active ) return;
    const plays = combatant => combatant && (game.user.isGM ? !combatant.hasPlayerOwner : combatant.isOwner);
    if ( plays(this.combatant) ) this._playCombatSound("yourTurn");
    else if ( plays(this.nextCombatant) ) this._playCombatSound("nextUp");
  }

  /**
   * While a creature waits for an ally that took over, an Initiative changed by hand may put it, or others of `coming` still to
   * act, ahead of the running turn, and they would lose their turn: the active GM's client has them go just behind it, in their
   * order, and an advance waits for that write.
   * shortcut: that place holds in later rounds too, until their Initiative changes or is rolled; a place for one round would
   * have to end as the round does, before the advance.
   */
  #passNobody(coming) {
    if ( !globalThis.game.users?.activeGM?.isSelf || !this.combatant || !sharedTurns() || ![...this.combatants].some(entry => heldTurn(entry, this.round)) ) return;
    const ahead = new Set(this.turns.slice(0, this.turn).map(leadOf));
    const passed = [...new Set(coming.map(leadOf))].filter(entry => ahead.has(entry) && stillToAct(entry, this.round));
    if ( !passed.length ) return;
    const written = this.#ordered.then(() => this.updateEmbeddedDocuments("Combatant", behindRunning(this, passed), {turnEvents: false}));
    this.#ordered = written.catch(error => console.warn("Wild Path | A turn passed over could not be put back", error));
    this.#turnWork = Promise.allSettled([this.#turnWork, this.#ordered]);
  }

  /** @override */
  _onCreateDescendantDocuments(parent, collection, documents, data, options, userId) {
    if ( collection === "combatants" ) this.#keepTurn(options);
    super._onCreateDescendantDocuments(parent, collection, documents, data, options, userId);
  }

  /** The place in the order, as it is now, of the creature whose turn it was at the last change; -1 without one. */
  #runningPlace() {
    const id = this.current?.combatantId;
    return id ? [...this.combatants.values()].sort(this._sortCombatants).findIndex(combatant => combatant.id === id) : -1;
  }

  /**
   * Foundry has a client that adds Combatants or changes their Initiative send the place the running creature gets
   * (`combatTurn`). Of two that roll at once neither knows the other's number yet, so the turn would land on somebody else: every
   * client works the place out itself, and the active GM's writes it.
   */
  #keepTurn(options) {
    const turn = this.#runningPlace();
    if ( (typeof options?.combatTurn !== "number") || (turn < 0) || (turn === options.combatTurn) ) return;
    options.combatTurn = turn;
    this.#writeTurn({turn});
  }

  /** The turn's place where a write from another client had it elsewhere; no turn begins or ends by it. */
  #writeTurn(place) {
    if ( globalThis.game.users?.activeGM?.isSelf ) void this.update(place, {diff: false, turnEvents: false, wildpath: {turnKept: true}})
      .catch(error => console.warn("Wild Path | The turn could not be kept", error));
  }

  /**
   * An advance made while its client did not know yet that an ally had taken over (`turnOf`, `_preUpdate`) would end that ally's
   * turn as it begins: every client keeps the turn where it was, and the active GM's writes it back. A place so written
   * (`#writeTurn`) that has changed on its way is worked out anew.
   * @override
   */
  _onUpdate(changed, options, userId) {
    const {round, turn, combatantId} = this.current ?? {};
    const ended = this.combatants?.get(options?.wildpath?.turnOf);
    const late = Boolean(ended) && (ended.id !== combatantId) && heldTurn(ended, round);
    if ( late ) this.updateSource({round, turn});
    const place = options?.wildpath?.turnKept ? this.#runningPlace() : -1;
    const moved = !late && (place >= 0) && (place !== this.turn);
    if ( moved ) this.updateSource({turn: place});
    super._onUpdate(changed, options, userId);
    if ( late ) this.#writeTurn({round, turn});
    else if ( moved ) this.#writeTurn({turn: place});
  }

  /** Lets another user's client ask the active GM's for a creature to go next or now (`goNext`, `takeTurn`); Foundry vouches for `user`. */
  static registerGoNextQuery() {
    CONFIG.queries[GO_NEXT_QUERY] = async ({combatId, id, turn=null}={}, {user}={}) => (user && (await game.combats.get(combatId)?.#changeOrder(id, user, turn))) || false;
  }

  /** Lets another user's client wait for the turn work of the active GM's (`#turnSettled`). */
  static registerTurnWorkQuery() {
    CONFIG.queries[TURN_WORK_QUERY] = async ({combatId}={}) => {
      await game.combats.get(combatId)?.#turnWork;
      return true;
    };
  }

  /**
   * Waits until the last advance's turn ends and starts have run on the active GM's client: a creature whose turn is
   * passed before its start has run would lose it (Actor#startTurn refuses a turn the combat has left), with its death
   * save and its Reaction. A prompt sent to a player is part of that work: the GM answers it or cancels its Action from
   * the Inspector. False when the turn should not advance: another press waits already, the turn changed meanwhile, no GM
   * is connected to run a started combat's turns, or the GM did not answer in time or left, which its user is told
   * (pressed again, it waits again). Previous Turn does not wait, but an advance after it still does.
   */
  async #turnSettled() {
    if ( this.#waiting ) return false;
    const now = turnKeyOf(this);
    const activeGM = () => globalThis.game?.users?.activeGM ?? null;
    const gm = activeGM();
    let settled = true;
    const tell = (level, key) => globalThis.ui?.notifications?.[level]?.(globalThis.game?.i18n?.localize?.(`WILDPATH.COMBAT.${key}`) ?? key);
    if ( !gm && this.started ) {
      tell("warn", "TurnNeedsGM");
      return false;
    }
    this.#waiting = true;
    const notice = setTimeout(() => tell("info", globalThis.game?.user?.isGM ? "TurnWorkWaitingGM" : "TurnWorkWaiting"), TURN_WORK_NOTICE_MS);
    try {
      if ( !gm || gm.isSelf ) await this.#turnWork;
      else if ( this.started && globalThis.game.user?.hasPermission?.("QUERY_USER") ) {
        settled = await gm.query(TURN_WORK_QUERY, {combatId: this.id}, {timeout: TURN_WORK_TIMEOUT_MS}).catch(() => false);
      }
    } finally {
      clearTimeout(notice);
      this.#waiting = false;
    }
    if ( turnKeyOf(this) !== now ) return false;
    if ( !settled ) tell("warn", activeGM() ? "TurnWorkHeld" : "TurnNeedsGM");
    return settled;
  }

  /**
   * Foundry starts whether or not every Combatant has its initiative, and one rolled later goes before the creature
   * already acting, so it loses its first turn: the GM is asked first. `askInitiative: false` starts as it is (tests, macros).
   * @override
   */
  async startCombat({askInitiative=true}={}) {
    const missing = () => [...this.combatants].filter(combatant => !Number.isFinite(combatant.initiative));
    if ( askInitiative && missing().length ) {
      const {i18n} = globalThis.game;
      const answer = await globalThis.foundry.applications.api.DialogV2.wait({classes: ["wildpath", "themed", "theme-light"], rejectClose: false,
        window: {title: i18n.localize("WILDPATH.COMBAT.InitiativeMissingTitle")},
        content: `<p>${globalThis.foundry.utils.escapeHTML(i18n.format("WILDPATH.COMBAT.InitiativeMissing",
          {names: missing().map(({name}) => name).join(", ")}))}</p>`,
        buttons: [
          {action: "roll", label: "WILDPATH.COMBAT.InitiativeRoll", default: true},
          {action: "start", label: "WILDPATH.COMBAT.InitiativeStart"},
          {action: "cancel", label: "WILDPATH.COMBAT.InitiativeCancel"}
        ]});
      if ( answer === "roll" ) await this.rollInitiative(missing().map(({id}) => id));
      // A physical roll closed leaves some without: not started, and Start asks again.
      if ( !["roll", "start"].includes(answer) || ((answer === "roll") && missing().length) || this.started ) return this;
    }
    // Initiative set by hand was never rolled here, and a 2014 creature is Surprised whatever it is.
    if ( askInitiative ) await beforeInitiative(this);
    if ( this.started ) return this;
    return super.startCombat();
  }

  /**
   * Foundry V14's advance, after the turn-end offers (`offerTurnEndActions`) on the client ending the turn: they come
   * before the advance, which `_onEndTurn` (after it, on the GM) cannot. A used offer holds the turn: Item#use only
   * declares the Action, and the authority asks its targets and spends its cost after that returns, so its user ends the
   * turn again once it is done (Q61: spent before the turn advances). Declined, closed or failed, the turn advances,
   * unless it was advanced meanwhile (another GM). Only in a started combat (Q119 (b) default).
   * @override
   */
  async nextTurn(...args) {
    if ( this.#offering || !(await this.#turnSettled()) ) return this;
    const now = turnKeyOf(this);
    const actor = this.started ? (this.combatant?.actor ?? null) : null;
    if ( actor?.isOwner ) {
      this.#offering = true;
      let used = false;
      try {
        used = await offerTurnEndActions(actor, this.combatant?.token ?? null);
      } catch (error) {
        console.warn("Wild Path | A turn-end offer failed", error);
      } finally {
        this.#offering = false;
      }
      await this.#ordered; // one taking over while it was offered
      if ( used || (turnKeyOf(this) !== now) ) return this;
    }
    return this.#advance(super.nextTurn(...args));
  }

  /** An advance being written: a change of the order asked meanwhile is judged after it (`#changeOrder`). */
  #advance(passing) {
    this.#ordered = Promise.allSettled([this.#ordered, passing]);
    return passing;
  }

  /** @override */
  async nextRound(...args) {
    return (await this.#turnSettled()) ? this.#advance(super.nextRound(...args)) : this;
  }

  /* -------------------------------------------- */

  /**
   * A fight begun again (from round 0) runs its first round's turns anew, in the order rolled, and gives Lair Actions back in it.
   * With shared turns on, a change of turn names whose turn its client takes it from (`_onUpdate`).
   * @override
   */
  async _preUpdate(changes, options, user) {
    if ( (await super._preUpdate(changes, options, user)) === false ) return false;
    if ( ("turn" in changes) && this.combatant && sharedTurns() ) (options.wildpath ??= {}).turnOf = this.combatant.id;
    if ( this.round || !(changes.round > 0) ) return undefined;
    const counted = ["lairRound", "roundStarted", "roundEnded"].filter(key => this.flags?.wildpath?.[key]);
    if ( counted.length ) changes.flags = {...changes.flags, wildpath: {...changes.flags?.wildpath, ...Object.fromEntries(counted.map(key => [key, 0]))}};
    const ran = [...this.combatants].filter(({flags}) => ["turnStarted", "turnEnded", "turnPlace", "turnHeld"].some(key => flags?.wildpath?.[key]));
    if ( ran.length ) await this.updateEmbeddedDocuments("Combatant",
      ran.map(({id, flags}) => ({_id: id, ...(flags.wildpath.turnPlace ? {"flags.wildpath.turnPlace": null} : {}), ...(flags.wildpath.turnHeld ? {"flags.wildpath.turnHeld": 0} : {}),
        "flags.wildpath.turnStarted": 0, "flags.wildpath.turnEnded": 0, ...(flags.wildpath.firstTurn ? {"flags.wildpath.firstTurn": null} : {}),
        "flags.wildpath.turnStartedOpen": false, "flags.wildpath.turnEndedOpen": false})), {turnEvents: false});
    return undefined;
  }

  /**
   * Whether this combatant's turn start or end (`key`: "turnStarted" or "turnEnded", the last round whose one ran, on its
   * flags) has yet to run in its context's round, recorded before it runs. Foundry sends both again when the turn order is
   * stepped back and forward, which is no new turn: such a start only refills and ends what lasts until it (_onStartTurn).
   * Its first start in this fight records its round (`flags.wildpath.firstTurn`: beganIn), as one may join late.
   * shortcut: a combatant moved later in the order after its turn gets no second turn that round, and one dying or burning
   * only since its first start waits for the next round's; upgrade if a table asks.
   */
  async #firstTime(combatant, key, {round}) {
    const last = combatant?.flags?.wildpath?.[key] ?? 0;
    if ( Number(round) <= last ) return false;
    await this.#recordTurn(combatant, key, round, true, ((key === "turnStarted") && !last) ? {"flags.wildpath.firstTurn": round} : {});
    return true;
  }

  /** Whether the fight was deleted: Foundry's loop over a turn change goes on, but there is nothing left to record on. */
  #deleted() {
    return globalThis.game?.combats?.has?.(this.id) === false;
  }

  /** Whether another GM is the active one: Foundry's loop over a turn change began here, and goes on after a takeover. */
  #takenOver() {
    const gm = globalThis.game?.users?.activeGM;
    return Boolean(gm) && (gm.id !== globalThis.game.user?.id);
  }

  /** `open` while that start or end still runs: left so, the GM's page went away in the middle of it (tellCutTurns). */
  async #recordTurn(combatant, key, round, open=false, more={}) {
    if ( this.#deleted() ) return;
    await combatant?.update?.({[`flags.wildpath.${key}`]: round, [`flags.wildpath.${key}Open`]: open, ...more}, {render: false, turnEvents: false});
  }

  /**
   * Its start or end (`key`) is over, whatever came of it. Not on a client that another GM took over from meanwhile: its
   * prompts were cancelled and its last steps refused, so it stays open for the new active GM to be told (tellCutTurns).
   */
  async #closeTurn(combatant, key) {
    if ( this.#takenOver() ) return;
    try {
      await this.#recordTurn(combatant, key, combatant?.flags?.wildpath?.[key] ?? 0);
    } catch (error) {
      console.warn("Wild Path | The end of a turn's work could not be recorded", error); // the combat ended meanwhile
    }
  }

  /**
   * Tells the GMs, once, of each turn start and end in this combat that was cut off (the active GM's page reloaded during
   * one of its prompts) or never ran (the turn passed while no GM was there), and what of it may be missing. Run by the
   * active GM's client as it becomes ready or takes over. The running turn's start, when it never began, runs now.
   * shortcut: nothing begun is run again, as which areas and Triggers had already answered is not known, nor a missed turn
   * end, as the creature may have moved since; record each as it runs if finishing by hand is too much work.
   */
  async tellCutTurns() {
    await this.#turnWork; // this client's own turn change, if one runs
    if ( !this.started ) return;
    const i18n = globalThis.game.i18n;
    const ran = (combatant, key) => combatant?.flags?.wildpath?.[key] ?? 0;
    // Turns that started, are over in the order, and never got their end.
    const turns = this.turns ?? [];
    const over = combatant => (ran(combatant, "turnStarted") < this.round)
      || ((ran(combatant, "turnStarted") === this.round) && (turns.indexOf(combatant) < (this.turn ?? 0)));
    const cut = [...this.combatants].flatMap(combatant => ["turnEnded", "turnStarted"]
      .filter(key => combatant.flags?.wildpath?.[`${key}Open`]
        || ((key === "turnEnded") && over(combatant) && (ran(combatant, "turnStarted") > ran(combatant, "turnEnded"))))
      .map(key => ({combatant, key})));
    const incoming = this.combatant ?? null;
    // A fight saved before turns were recorded has none to compare with.
    const missed = Boolean(incoming) && (ran(incoming, "turnStarted") < this.round)
      && [...this.combatants].some(combatant => ran(combatant, "turnStarted") > 0);
    if ( !cut.length && !missed ) return;
    const line = (key, combatant) => `<p>${i18n.format(`WILDPATH.COMBAT.${key}`,
      {name: globalThis.foundry.utils.escapeHTML(combatant.name ?? "")})}</p>`;
    const lines = [...cut.map(({combatant, key}) => line((key === "turnStarted") ? "CutTurnStart" : "CutTurnEnd", combatant)),
      ...(missed ? [line("MissedTurnStart", incoming)] : [])];
    const {round, turn} = this;
    const work = (async () => {
      await globalThis.ChatMessage.create({content: lines.join(""), whisper: globalThis.ChatMessage.getWhisperRecipients("GM").map(user => user.id)});
      for ( const {combatant, key} of cut ) await this.#recordTurn(combatant, key, Math.max(ran(combatant, key), ran(combatant, "turnStarted")));
      if ( !missed || (this.round !== round) || (this.turn !== turn) ) return;
      await this.#beginTurn(incoming);
    })();
    this.#turnWork = Promise.allSettled([work]);
    await work;
  }

  /**
   * Foundry V14 awaits these between the last turn's end and the first turn's start, on the active GM's client.
   * @override
   */
  async _onEndRound(context={}) {
    await super._onEndRound(context);
    await this.#raiseRound("round.ended", "roundEnded", context);
  }

  /** @override */
  async _onStartRound(context={}) {
    await super._onStartRound(context);
    await this.#raiseRound("round.started", "roundStarted", context);
  }

  /**
   * The creatures' Triggers on a round's start or end, once for that round: `key` on the combat's flags holds the last one
   * raised, as stepping the rounds back and forward is no new round. Round 0, before a fight begins, is none.
   */
  async #raiseRound(event, key, {round}) {
    if ( !(round > (this.flags?.wildpath?.[key] ?? 0)) || this.#takenOver() || this.#deleted() ) return;
    try {
      await this.setFlag("wildpath", key, round);
      await globalThis.game?.wildpath?.automation?.onRound?.(event, round, this.turns ?? this.combatants ?? []);
    } catch (error) {
      console.warn(`Wild Path | Automatic triggers failed on ${event}`, error);
    }
  }

  /**
   * Foundry V14 invokes this after the Combat update, on one designated GM user, for the actual
   * incoming Combatant. This is the authoritative place for turn-start resource recovery.
   * @param {Combatant} combatant
   * @param {object} context
   * @returns {Promise<object|undefined>}
   */
  async _onStartTurn(combatant, context={}) {
    await super._onStartTurn(combatant, context);
    if ( this.#deleted() ) return undefined;
    if ( this.#takenOver() ) return undefined; // never begun here, so the new active GM's client runs it (tellCutTurns)
    if ( heldTurn(combatant, context.round) ) return this.#resumeTurn(combatant, context);
    const previous = combatant?.flags?.wildpath?.turnStarted ?? 0;
    const first = await this.#firstTime(combatant, "turnStarted", context);
    try {
      return await this.#startTurn(combatant, context, {first, previous});
    } finally {
      if ( first ) await this.#closeTurn(combatant, "turnStarted");
    }
  }

  /**
   * A turn that began this round and waited while others took theirs (heldTurn) goes on: nothing is refilled or runs a second
   * time (a Reaction spent meanwhile stays spent), but what forces its creature to act is asked of the GM again, as its question found the turn gone.
   */
  async #resumeTurn(combatant, {skipped=false}) {
    await combatant.update({"flags.wildpath.turnHeld": 0}, {render: false, turnEvents: false});
    if ( skipped ) return undefined;
    await this.#startAnyTurn();
    this.#forceTurn(combatant);
    return undefined;
  }

  /** What forces it to move or attack; it asks the GM, so the turn does not wait. */
  #forceTurn(combatant) {
    void globalThis.game?.wildpath?.forcedTurns?.onTurnStart?.({combatant})
      .catch(error => console.warn("Wild Path | A forced turn failed", error));
  }

  /** The work of `_onStartTurn`; `first` in its round, `previous` the round of its last start. */
  async #startTurn(combatant, context, {first, previous}) {
    if ( first ) await this.#refillLairActions();
    if ( this.#deleted() ) return undefined; // as its turn started, so it has none

    const actor = combatant?.actor ?? null;
    if ( !actor ) {
      await this.#startAnyTurn();
      return undefined;
    }

    // One that joined ahead of it meanwhile moved its place in the order, not its turn.
    if ( (this.round === context.round) && (this.combatant?.id === combatant.id) ) context = {...context, turn: this.turn};
    const events = getCombatTurnStartLifecycleEvents(this, combatant, context);
    const recovery = await actor.startTurn({
      combat: this,
      combatant,
      context,
      events,
      again: !first
    });
    await this.#startAnyTurn(); // after its own refill, which such a pool may read (a Marilith's own Reaction)
    if ( recovery?.ok === false ) {
      // The combat had already moved on, so its turn never started: stepping back to it and forward still can.
      await this.#recordTurn(combatant, "turnStarted", previous);
      console.warn("Wild Path | Managed Combat turn recovery rejected", recovery);
      return {ok: false, recovery, events};
    }
    await this.#refillControlled(actor);

    const lifecycle = await executeEffectLifecycleCommit({
      actors: [actor],
      events,
      authority: foundryManagedCombatAuthority(),
      metadata: {
        hook: "Combat#_onStartTurn",
        combatId: this.id ?? this._id ?? null,
        combatantId: combatant?.id ?? combatant?._id ?? null
      }
    });
    if ( !lifecycle.ok ) {
      console.warn("Wild Path | Managed Combat turn lifecycle commit failed", lifecycle);
    }
    // Stepped back to and forward again: its dice, damage and triggers of this turn start have run.
    if ( !first ) return {ok: lifecycle.ok !== false, recovery, lifecycle, events};
    // A condition's damage at turn start follows the dying rules too.
    // Its conditions' damage at turn start (Bleeding, applied by startTurn) and the lifecycle's: a drop to 0 may be kept
    // up first (Relentless Endurance, Undead Fortitude: rescue).
    const died = await globalThis.game?.wildpath?.dying?.afterPlans?.(actor, [...(recovery?.triggers?.mutationPlans ?? []),
      ...(lifecycle.mutationPlans ?? [])], {rescue: true});
    // Its areas that end with it go now, so none answers this turn start; the rest settles last (dying.onTurnStart).
    if ( died === true ) await globalThis.game?.wildpath?.dying?.endAreas?.(actor);
    await this.#applyTurnEvent("turn.started", combatant, context);
    // Summons whose rounds have run out leave before the turn goes on.
    try {
      await globalThis.game?.wildpath?.summons?.onTurnStart?.(this);
    } catch (error) {
      console.warn("Wild Path | Summon expiry failed", error);
    }
    // 2024: a dying character rolls its death save at the start of its turn; last, a death in this turn start settles.
    try {
      await globalThis.game?.wildpath?.dying?.onTurnStart?.({combatant, died: died === true});
    } catch (error) {
      console.warn("Wild Path | Death save failed", error);
    }
    // Once all else has answered its turn start.
    this.#forceTurn(combatant);

    return {
      ok: recovery?.ok !== false && lifecycle.ok !== false,
      recovery,
      lifecycle,
      events
    };
  }

  /**
   * Lasting areas the ending combatant stands in, and its own automatic triggers, answer `turn.ended`. Runs on
   * Foundry's designated GM only.
   * @param {Combatant} combatant
   * @param {object} context
   */
  async _onEndTurn(combatant, context={}) {
    await super._onEndTurn(combatant, context);
    if ( this.#takenOver() || this.#deleted() ) return;
    if ( !(await this.#firstTime(combatant, "turnEnded", context)) ) return;
    try {
      await this.#endTurn(combatant, context);
    } finally {
      await this.#closeTurn(combatant, "turnEnded");
    }
  }

  /** The work of `_onEndTurn`. */
  async #endTurn(combatant, context) {
    await this.#applyTurnEvent("turn.ended", combatant, context);
    // Marks it gave and did not attack, and what holds it too far from its giver; after its Triggers have read them.
    try {
      await globalThis.game?.wildpath?.endEffectsAtTurnEnd?.({combatant, context});
    } catch (error) {
      console.warn("Wild Path | Effects ending with a turn failed", error);
    }
    // The damage its turn-end Triggers read as stopping them ("unless it has taken Fire damage since its last turn") counts
    // again from now.
    try {
      await globalThis.game?.wildpath?.dying?.onTurnEnd?.({combatant});
    } catch (error) {
      console.warn("Wild Path | A turn-end damage record failed", error);
    }
    // In a chase, its complication roll (applications/chases.mjs).
    try {
      await chaseTurnEnded(combatant);
    } catch (error) {
      console.warn("Wild Path | A chase complication roll failed", error);
    }
    // 2014: a surprised creature's first turn has passed (2024 ends it when its initiative is rolled).
    const actor = combatant?.actor;
    if ( actor?.statuses?.has?.("surprised") && (globalThis.game?.settings?.get?.("wildpath", "rulesVersion") === "2014") ) {
      await actor.toggleCondition?.("surprised", {levels: -1});
    }
  }

  /**
   * Foundry's V14 `Combat#rollInitiative`, each die by the dice policy (`Combatant#rollInitiativeDice`), so a physical
   * roller types it. Closing one prompt stops there; those already rolled are kept. Identical monsters
   * (`Combatant#initiativeLikeness`) share one roll (Q163 (a)): one not rolled yet takes the initiative most of its kind
   * have, without a roll, and a reroll counts for those that had the same number, so one changed by hand keeps its own.
   * A player's own summon is rolled by the active GM's client, as the server refuses their write, with every roll in it (mayWrite).
   * @override
   */
  async rollInitiative(ids, {formula=null, updateTurn=true, messageMode, messageOptions={}}={}) {
    const updates = [];
    const messages = [];
    // Each Combatant's d20 as rolled, for `initiative.rolled`: told with the write, not stored.
    const naturals = {};
    const requested = new Set(typeof ids === "string" ? [ids] : ids);
    const {user, users} = globalThis.game ?? {};
    const forGM = user ? [...requested].map(id => this.combatants.get(id)).filter(entry => entry?.isOwner && !mayWrite(entry, user)) : [];
    if ( forGM.length ) {
      for ( const {id} of forGM ) requested.delete(id);
      const {activeGM} = users ?? {};
      if ( !activeGM ) globalThis.ui.notifications.warn(noticeText(game.i18n.format("WILDPATH.COMBAT.InitiativeNoGM", {names: forGM.map(({name}) => name).join(", ")})));
      // One the GM leaves or takes longer over stays without Initiative, to roll again.
      await Promise.all([activeGM?.query(ROLL_QUERY, {combatId: this.id, ids: forGM.map(({id}) => id), formula}, {timeout: TURN_WORK_TIMEOUT_MS}).catch(() => false),
        requested.size ? this.rollInitiative([...requested], {formula, updateTurn, messageMode, messageOptions}) : null]);
      return this;
    }
    if ( requested.size ) await beforeInitiative(this);
    const shares = globalThis.game?.settings?.get?.("wildpath", "sharedInitiative") !== false;
    const likeness = new Map(shares ? [...this.combatants.values()].filter(entry => entry.isOwner)
      .map(entry => [entry, entry.initiativeLikeness(formula)]) : []);
    const done = new Set();
    for ( const id of requested ) {
      const combatant = this.combatants.get(id);
      if ( !combatant?.isOwner || done.has(combatant) ) continue;
      const kind = likeness.get(combatant) ?? null;
      const alike = (kind === null) ? [combatant] : [...likeness.keys()].filter(entry => (likeness.get(entry) === kind) && !done.has(entry));
      const has = entry => Number.isFinite(entry.initiative);
      const held = (kind === null) ? [] : alike.filter(has);
      if ( !formula && !has(combatant) && held.length && !held.some(entry => requested.has(entry.id)) ) {
        const count = ({initiative}) => held.filter(entry => entry.initiative === initiative).length;
        const {initiative} = held.reduce((most, entry) => (count(entry) > count(most)) ? entry : most);
        for ( const entry of alike.filter(entry => !has(entry)) ) {
          done.add(entry);
          updates.push({_id: entry.id, initiative});
        }
        continue;
      }
      const numbers = new Set(alike.filter(entry => requested.has(entry.id)).map(entry => entry.initiative));
      const group = alike.filter(entry => numbers.has(entry.initiative));
      // A visible one speaks for the group, and names only those the players see.
      const secret = entry => entry.hidden || isUnnamed(entry.token);
      const lead = group.find(entry => !secret(entry)) ?? combatant;
      const named = group.filter(entry => secret(entry) === secret(lead));
      const name = (named.length > 1) ? game.i18n.format("WILDPATH.COMBAT.InitiativeGroup",
        {names: [...new Set(named.map(entry => entry.name))].join(", "), count: named.length}) : lead.name;
      const shown = await lead.rollInitiativeDice(formula, name);
      if ( !shown ) break;
      for ( const entry of group ) {
        done.add(entry);
        updates.push({_id: entry.id, initiative: shown.result.total});
        if ( !formula && Number.isInteger(shown.result.natural) ) naturals[entry.id] = shown.result.natural;
      }
      const chatData = await shown.roll.toMessage(foundry.utils.mergeObject({
        speaker: ChatMessage.getSpeaker({actor: lead.actor, token: lead.token, alias: lead.name}),
        flavor: game.i18n.format("COMBAT.RollsInitiative", {name: foundry.utils.escapeHTML(name)}),
        flags: {core: {initiativeRoll: true}, ...((group.length > 1) ? {wildpath: {initiativeGroup: group.map(entry => entry.id)}} : {})}
      }, messageOptions), {messageMode: messageMode ?? (secret(lead) ? "gm" : undefined), create: false});
      if ( messages.length ) chatData.sound = null; // One sound for the whole set, as Foundry's.
      messages.push(chatData);
    }
    if ( !updates.length ) return this;
    // A place chosen in the order (turnPlace) goes, by the same number too.
    for ( const update of updates ) if ( this.combatants.get(update._id)?.flags?.wildpath?.turnPlace ) update["flags.wildpath.turnPlace"] = null;
    await this.updateEmbeddedDocuments("Combatant", updates, {turnEvents: false,
      ...(Object.keys(naturals).length ? {wildpath: {initiativeNaturals: naturals}} : {}), ...(updateTurn ? {} : {combatTurn: this.turn})});
    if ( messages.length ) await ChatMessage.create(messages);
    return this;
  }

  /**
   * 2014 Lair Actions, at the top of the round (the maintainer's choice; initiative count 100, before anyone): on the
   * round's first turn every creature in the combat with such a pool (`refillsAtInitiative`) has it back, and the GM is
   * told who may take one. Recorded on the combat (`flags.wildpath.lairRound`) so a round does it once.
   */
  async #refillLairActions() {
    if ( this.flags?.wildpath?.lairRound === this.round ) return;
    const lairs = [];
    for ( const actor of new Set([...(this.combatants ?? [])].map(entry => entry.actor).filter(Boolean)) ) {
      const ids = (actor.getGrantedResources?.() ?? []).filter(grant => Number.isFinite(grant.refillsAtInitiative)).map(grant => grant.id);
      if ( !ids.length ) continue;
      const values = Object.fromEntries((actor.system?.pools ?? []).filter(pool => ids.includes(pool.id) && (pool.value !== pool.max))
        .map(pool => [pool.id, pool.max]));
      if ( Object.keys(values).length ) await actor.updatePools(values);
      lairs.push(actor.name ?? "");
    }
    if ( this.#deleted() ) return;
    await this.setFlag?.("wildpath", "lairRound", this.round);
    if ( lairs.length ) await globalThis.ChatMessage?.create?.({content: globalThis.foundry.utils.escapeHTML(globalThis.game?.i18n?.format?.("WILDPATH.COMBAT.LairActions",
      {names: lairs.join(", ")}) ?? lairs.join(", ")), whisper: globalThis.ChatMessage.getWhisperRecipients?.("GM")?.map(user => user.id) ?? []});
  }

  /** Every creature in the combat sets the pools it has anew on each turn, whoever's it is (Actor#startAnyTurn). */
  async #startAnyTurn() {
    for ( const actor of new Set([...(this.combatants ?? [])].map(entry => entry.actor).filter(Boolean)) ) await actor.startAnyTurn?.();
  }

  /**
   * A creature with no Combatant here that the incoming one controls (a summon that never acts, Q32's scope) moves in its
   * encounter (`movementTracked`) and has its movement back on its controller's turn, so it moves then (Q99 (c)). A
   * converted creature its controller moves has Speed 0, so it moves only by the move its controller gives it (Q33).
   */
  async #refillControlled(controller) {
    const listed = new Set([...(this.combatants ?? [])].map(entry => entry.tokenId));
    for ( const scene of globalThis.game?.scenes ?? [] ) for ( const token of scene.tokens ?? [] ) {
      if ( listed.has(token.id) || !controllersOfToken(token).includes(controller.uuid) ) continue;
      const actor = token.actor;
      if ( Number(actor?.system?.resources?.movement?.spent) > 0 ) await actor.update({"system.resources.movement.spent": 0});
    }
  }

  async #applyTurnEvent(event, combatant, context) {
    const hadEffects = [...(combatant?.actor?.effects ?? [])].map(effect => effect.id);
    // Each on its own: an area that fails (its Region deleted meanwhile) takes no Trigger with it.
    try {
      await globalThis.game?.wildpath?.areas?.onTurn?.(event, {combatant, context});
    } catch (error) {
      console.warn(`Wild Path | Lasting areas failed on ${event}`, error);
    }
    try {
      await globalThis.game?.wildpath?.automation?.dispatch?.(event, {actor: combatant?.actor ?? null, token: combatant?.token ?? null,
        // Its own round and turn: a turn that ended has already passed the combat on.
        data: {round: context?.round ?? null, turn: context?.turn ?? null, combatantId: combatant?.id ?? null, hadEffects}});
    } catch (error) {
      console.warn(`Wild Path | Automatic triggers failed on ${event}`, error);
    }
  }
}

/**
 * The Actions a creature is offered as its turn is about to end: each Action Item with `flags.wildpath.turnEndOffer: true`
 * (a 2014 sidekick's Helpful Assist, Q61; any homebrew "before your turn ends you may ..."), active, usable now as its
 * action bar says (its `requires` met) and its cost unspent as written, asked in turn of the user ending the turn, who
 * owns the creature (its player, or the GM for anyone: Q119 (b) default). Its Always / Ask / Never setting is a
 * reaction's (`reactionPolicy`): Never is not offered, Always is used without asking. The first one used (Item#use: its
 * choices, targets and cost, as the bar does) ends the offers and is true; the next end of the turn offers again what
 * is still unspent.
 */
async function offerTurnEndActions(actor, token) {
  const i18n = globalThis.game?.i18n;
  const localize = key => i18n?.localize?.(key) ?? key;
  const escape = text => globalThis.foundry?.utils?.escapeHTML?.(String(text ?? "")) ?? String(text ?? "");
  for ( const item of [...(actor.items ?? [])] ) {
    if ( (item.type !== "action") || (item.flags?.wildpath?.turnEndOffer !== true) || (item.system?.active === false) ) continue;
    const policy = reactionPolicyOf(item);
    if ( (policy === "never") || actionUnavailableReason({actor, action: item, localize,
      targetInRange: definition => eligibleTargetInRange(definition, token), place: placeContext(token)}) ) continue;
    // Its cost as written: an Action standing in for a spent Bonus Action (the project's rule) is not what it left unspent.
    if ( !actor.canUseAction(item, {policies: {allowActionForSpentBonusAction: false}}) ) continue;
    // Escaped for both: Foundry shows a notice's text as HTML too.
    const format = key => i18n?.format?.(key, {name: escape(item.name), creature: escape(actor.name)}) ?? escape(item.name);
    const yes = (policy === "always") || await globalThis.foundry?.applications?.api?.DialogV2?.confirm?.({
      classes: ["wildpath", "themed", "theme-light"], window: {title: localize("WILDPATH.COMBAT.TurnEndOfferTitle")},
      content: `<p>${format("WILDPATH.COMBAT.TurnEndOffer")}</p>`, rejectClose: false});
    if ( yes && (await item.use()) ) {
      globalThis.ui?.notifications?.info?.(format("WILDPATH.COMBAT.TurnEndOfferUsed"));
      return true;
    }
  }
  return false;
}

/** The commit authority of the active GM's own client, which alone runs a Combat's turns and end. */
export function foundryManagedCombatAuthority() {
  const user = globalThis.game?.user ?? null;
  const userId = user?.id ?? null;
  return {
    isGM: true,
    canCommit: true,
    userId,
    activeUserId: userId,
    activeGMId: userId
  };
}
