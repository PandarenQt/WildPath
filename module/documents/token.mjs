import {
  buildFoundryMovementIntent
} from "../adapters/foundry-v14-movement-adapter.mjs";
import {movementMessage} from "../helpers/refusal-messages.mjs";
import {prepareFoundryReactionCheckpoints} from "../adapters/foundry-v14-reaction-checkpoint-adapter.mjs";
import {lookingFrom} from "../adapters/foundry-v14-acting-origin.mjs";
import {isStagedMovementWrite} from "../adapters/foundry-v14-staged-movement-commit.mjs";
import {applyLightToToken, applySensesToToken, planeHidesFromPlayers, sensesKey, sightJudged} from "../adapters/foundry-v14-senses.mjs";
import {noticeText} from "../helpers/gm-notice.mjs";
import {lacksModeSpeed} from "../helpers/movement-modes.mjs";

const BaseTokenDocument = globalThis.TokenDocument ?? class {};

/**
 * Each Token's creature's senses as of its last preparation (its vision is prepared again when they change). Kept
 * beside it, not in a private field: Foundry prepares a Token while constructing it, before its fields exist.
 */
const PREPARED_SENSES = new WeakMap();

/** More than any `sort` a Scene's Tokens reach, so a vehicle stays under those aboard. */
const BENEATH = 1_000_000;

export default class WildPathTokenDocument extends BaseTokenDocument {
  /** @inheritDoc Its sight and detection modes follow its creature's senses (adapters/foundry-v14-senses.mts). */
  _prepareDetectionModes() {
    // An Action aimed from its space is aimed with its user's own senses.
    const viewer = lookingFrom(this);
    if ( viewer ) this.sight.enabled = true;
    applySensesToToken(viewer ? {actor: viewer, sight: this.sight, detectionModes: this.detectionModes} : this);
    PREPARED_SENSES.set(this, sensesKey(this));
    super._prepareDetectionModes();
  }

  /** Whether no player's creature sees the plane it is on: no public card or prompt names it (isUnnamed). */
  get unseen() {
    return planeHidesFromPlayers(this);
  }

  /**
   * @inheritDoc Its light follows its creature's (a lit Torch: adapters/foundry-v14-senses.mts). A vehicle is drawn, and
   * clicked, beneath the creatures at its height: Foundry keeps the Token last picked on top, which hid everyone aboard.
   */
  prepareDerivedData() {
    super.prepareDerivedData();
    keepMode(this);
    if ( this.actor?.type === "vehicle" ) this.sort = (Number(this._source.sort) || 0) - BENEATH;
    applyLightToToken(this);
  }

  /** @inheritDoc When its creature's senses or light change, its vision and light are prepared and drawn again. */
  _onRelatedUpdate(update={}, operation={}) {
    // As it was before: Foundry's own refresh may prepare it again.
    const before = PREPARED_SENSES.get(this);
    super._onRelatedUpdate(update, operation);
    keepMode(this);
    if ( sensesKey(this) === before ) {
      // Its wounds or conditions may be what another's sense notices it by, or what hides another from it.
      if ( this.object && sightJudged(this.parent) ) globalThis.canvas?.perception?.update?.({refreshVision: true});
      return;
    }
    this.reset();
    this.object?.initializeVisionSource?.();
    this.object?.initializeLightSource?.();
    // Whom it sees, and who sees it, where neither has a source of its own to draw again (its plane: planeHidesToken).
    if ( this.object ) globalThis.canvas?.perception?.update?.({refreshVision: true});
  }

  /**
   * @inheritDoc A copy of a Token (what a drag shows) builds its creature too, and Foundry has the copy's effects counted for
   * expiry beside the real ones. Each was then deleted twice as it ran out, in one batch: the second failed it, so effects
   * after it in the batch never ended and no other client was told of those before it.
   */
  _onDeltaMaterialized() {
    super._onDeltaMaterialized();
    if ( this.actor && (this.parent?.tokens?.get(this.id) !== this) ) globalThis.foundry.documents.ActiveEffect.registry.deleteFromParent(this.actor);
  }

  /**
   * An unlinked Token is created with its ActorDelta in its source. Created with `delta: null` (what
   * `Actor#getTokenDocument().toObject()` gives), Foundry V14's server keeps the delta apart from the Token it saves,
   * so the next write to the delta drops what the first wrote: a summon's controllers and ownership were lost once its
   * bonuses were written, and its Player could not move it (live QA round 1). Foundry's client relinks only its own copy.
   * @inheritDoc
   */
  async _preCreate(data, options, user) {
    const allowed = await super._preCreate(data, options, user);
    if ( allowed === false ) return false;
    if ( !this.actorLink && this.actorId && !this._source?.delta ) this.updateSource({delta: {}});
    return allowed;
  }

  async _preUpdate(changed, operation, user) {
    const runtime = globalThis.game?.wildpath?.movement;
    if ( runtime?.prepareReactionCheckpoints && !isStagedMovementWrite(this, operation, changed) ) {
      try {
        // A refused preparation was already notified by the movement authority.
        if ( await prepareFoundryReactionCheckpoints(this, changed, operation, user, runtime,
          operation.movement?.[this.id]?.id ?? globalThis.foundry.utils.randomID()) === false ) return false;
      } catch (error) {
        notifyMovementFailure(error.message);
        return false;
      }
    }
    return super._preUpdate(changed, operation, user);
  }
  /**
   * Foundry V14 awaits this protected lifecycle after it has determined final movement
   * waypoints. This remains an approve/reject gate; checkpoint preparation occurs earlier.
   * @param {object} movement
   * @param {object} operation
   * @returns {Promise<boolean|void>}
   */
  async _preUpdateMovement(movement, operation={}) {
    const parentResult = typeof super._preUpdateMovement === "function"
      ? await super._preUpdateMovement(movement, operation)
      : undefined;
    if ( parentResult === false ) return false;
    if ( isStagedMovementWrite(this, operation, movement.destination) ) return parentResult;

    const runtime = globalThis.game?.wildpath?.movement;
    if ( !runtime || typeof runtime.requestMovementApproval !== "function" ) {
      notifyMovementFailure("Wild Path movement authority is not available.");
      return false;
    }

    const intent = buildFoundryMovementIntent({
      tokenDocument: this,
      movement,
      operation,
      user: currentUser()
    });
    if ( !intent.ok ) {
      notifyMovementFailure(intent.reason ?? intent.code ?? "Movement could not be prepared for Wild Path validation.");
      return false;
    }

    // The movement authority notifies every refusal it returns.
    const approval = await runtime.requestMovementApproval(intent.intent);
    if ( approval?.approved !== true ) {
      // The Token HUD keeps the height typed into it, which the Token did not take.
      const hud = globalThis.canvas?.tokens?.hud;
      if ( hud?.rendered && (hud.document === this) ) void hud.render();
      return false;
    }
    if ( approval.reactionBoundary ) runtime.expectReactionPause(approval.reactionBoundary);
    return parentResult;
  }
}

/**
 * `token` moves the way it is set to, or by Foundry's default while its creature lacks the Speed that needs: left on Fly
 * once the Fly spell ended, every move was refused and it was stuck where it stood.
 */
function keepMode(token) {
  const chosen = token._source?.movementAction;
  if ( chosen ) token.movementAction = lacksModeSpeed(chosen, token.actor) ? token._inferMovementAction() : chosen;
}

function currentUser() {
  return globalThis.game?.user ?? null;
}

function notifyMovementFailure(reason) {
  if ( !reason ) return;
  if ( typeof globalThis.ui?.notifications?.warn === "function" ) {
    globalThis.ui.notifications.warn(noticeText(movementMessage({reason}, globalThis.game)));
  } else if ( typeof globalThis.console?.warn === "function" ) {
    globalThis.console.warn("Wild Path | Movement", reason);
  }
}
