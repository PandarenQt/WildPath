// Fixtures and proofs shared by the Quench batches and their Node tests. Never loaded at system startup.
import {fieldKey, footprintDistance} from "../../helpers/grid-footprints.mjs";

/** The one Foundry build the staged-movement batch runs on. */
export const QA_FOUNDRY_BUILD = 369;
const check = (value, reason) => {if (!value) throw new Error(reason);};
const clone = value => value == null ? null : JSON.parse(JSON.stringify(value));

export function qaActionData(runId) {
  return {
    name: "QA ordinary melee", type: "action",
    system: {
      active: true,
      modifiers: [{id: "qa-attack", selector: "attack.weapon", domains: ["attack.weapon"],
        label: "QA attack modifier", type: "untyped", value: 4, enabled: true}],
      definition: {
        schemaVersion: 1, id: `action:qa-melee:${runId}`, label: "QA ordinary melee",
        costs: {allOf: [{capability: "action", amount: 1}]},
        targeting: {type: "single", required: true, count: 1},
        range: {type: "reach", distance: {value: 5, unit: "ft"}},
        // Supported persisted policy, confined to this marked Item. Still requests a real d20.
        attack: {type: "melee", statistic: "weapon", defenseKey: "ac",
          policy: {naturalCriticalHits: false, naturalCriticalMisses: false}},
        damage: [{id: "qa-fixed", expression: {type: "constant", value: 6},
          damageType: "slashing", provenance: "weapon-base"}]
      }
    }
  };
}

export function verifyDigitalRoll(result, resolutionId) {
  check(result?.resolutionId === resolutionId, "Roll resolutionId mismatch");
  check(result.provider?.id === "foundry-digital" && result.provider?.type === "foundry-digital",
    "Expected the registered Foundry digital provider");
  check(result.provenance?.type === "foundry-digital" && result.provenance?.method === "digital"
    && result.provenance?.source === "foundry-roll", "Missing real Foundry digital provenance");
  check(result.raw?.foundryRoll && Array.isArray(result.raw.foundryRoll.terms), "Missing serialized Foundry Roll terms");
  check(Number.isInteger(result.natural) && result.natural >= 1 && result.natural <= 20,
    "Expected a natural d20 result");
  check(result.total === result.natural + 4, "Expected Actor-derived +4 attack modifier");
}

export function footprintSnapshot(footprint) {
  if (!footprint) return null;
  return clone({topology:footprint.topology,size:footprint.size,anchor:footprint.anchor,fields:footprint.fields});
}
function footprintKey(footprint) {
  check(["square","hex"].includes(footprint?.topology) && footprint.anchor && footprint.fields?.length,
    "Missing full tactical footprint evidence.");
  const keys = footprint.fields.map(f => fieldKey(f,footprint.topology)).sort();
  check(new Set(keys).size === keys.length,"Duplicate footprint fields.");
  return JSON.stringify([footprint.topology,fieldKey(footprint.anchor,footprint.topology),keys]);
}
const sameFootprint = (a,b) => footprintKey(a) === footprintKey(b);

export function captureMovementQA(state, renderedPosition, renderedFootprint) {
  const cursor = state.results.movement, child = state.metadata.activeChildResolution;
  const event = state.results.proposedMovement;
  const window = state.metadata.reactionWindows?.find(w => w.event?.id === event?.id);
  return clone({resolutionId:state.id,status:state.status,stage:state.currentStageId,cursor,
    renderedPosition,renderedFootprint:footprintSnapshot(renderedFootprint),
    origin:footprintSnapshot(state.input.movement.evaluation.footprints[0]),
    logical:footprintSnapshot(state.input.movement.evaluation.footprints[cursor.completedTransitionCount]),
    event:event ? {id:event.id,type:event.type,phase:event.phase,data:{transitionIndex:event.data.transitionIndex,
      previous:footprintSnapshot(event.data.previous),proposed:footprintSnapshot(event.data.proposed),
      cumulativeCost:event.data.cumulativeCost,relations:event.data.relations}} : null,
    window:window ? {id:window.id,timing:window.timing,offeredCandidateIds:window.offeredCandidateIds} : null,
    pendingChoice:state.pendingRequests.some(r => r.type === "reaction-choice"),
    child:child ? {id:child.id,status:child.status,source:child.source,rollResults:child.rollResults,
      targetFootprints:child.input?.context?.spatial?.targetFootprints?.map(t => ({target:t.target,
        footprint:footprintSnapshot(t.footprint)}))} : null});
}

function verifyInterruption(entry, prepared) {
  check(entry?.resolutionId === prepared.resolutionId,"Missing matching interruption evidence.");
  check(entry.cursor?.completedTransitionCount === 1 && entry.event?.data?.transitionIndex === 1,
    "Reaction must precede transition 1, after exactly one completed logical transition.");
  check(entry.event.type === "movement.transition-proposed" && entry.event.phase === "interrupt"
    && entry.window?.timing === "before-transition" && entry.window.offeredCandidateIds?.length === 1,
    "Missing pre-transition reaction discovery.");
  const relation = entry.event.data.relations?.qaReactor;
  check(relation?.leavesReach === true && relation.withinBefore === true && relation.withinAfter === false
    && relation.before === 1 && relation.after === 2 && relation.reachFields === 1,
    "Missing full-footprint leavesReach evidence.");
  check(sameFootprint(entry.logical,entry.event.data.previous),"Event previous footprint disagrees with completed cursor.");
  check(!sameFootprint(entry.logical,entry.origin),"Fixture does not distinguish logical position from origin.");
  check(sameFootprint(entry.renderedFootprint,entry.origin)
    && entry.renderedPosition.x === prepared.origin.x && entry.renderedPosition.y === prepared.origin.y,
    "Token moved from rendered origin before final commit.");
  check(!sameFootprint(entry.logical,entry.event.data.proposed),"Proposed footprint has already traversed.");
  if (prepared.variant === "large-hex-decline") {
    for (const f of [entry.origin,entry.logical,entry.event.data.previous,entry.event.data.proposed,entry.renderedFootprint]) {
      check(f.topology === "hex" && f.size === "large" && f.fields.length === 3,
        "Large hex QA requires full three-field footprints.");
    }
  }
}

export function verifyPendingMovementQA(entry, prepared) {
  verifyInterruption(entry,prepared);
  check(entry.pendingChoice && !entry.child,"Run the pending proof before answering the reaction choice.");
  return true;
}

export function verifyMovementQA({state,prepared,after,pending,children=[]}) {
  check(state?.status === "completed","Movement has not completed; inspect dump() and pending prompts.");
  const used = ["miss","hit","stop"].includes(prepared.mode), stopped = prepared.mode === "stop";
  const count = stopped ? 1 : 3, expected = prepared.route[count-1];
  const outcome = state.results.movementOutcome, evaluation = state.input.movement.evaluation;
  check(after.x === expected.x && after.y === expected.y,"Unexpected completed position.");
  check(after.movement === 30-count*5,"Unexpected movement payment.");
  check(after.reaction === (used ? 0 : 1),"Unexpected reaction payment.");
  check(after.hp === (["hit","stop"].includes(prepared.mode) ? 24 : 30),"Unexpected child damage.");
  check(outcome?.stopped === stopped && outcome.committed === true && outcome.completedTransitionCount === count
    && outcome.intendedTransitionCount === 3,"Unexpected continuation outcome.");
  check(sameFootprint(outcome.footprint,evaluation.footprints[count]),"Final logical footprint mismatch.");
  check(sameFootprint(after.footprint,outcome.footprint),"Persisted Token footprint disagrees with final logical position.");
  const windows = (state.metadata.reactionWindows ?? []).filter(w => w.offeredCandidateIds.length);
  if (prepared.mode === "ordinary") {
    check(!windows.length && !children.length,"Ordinary movement unexpectedly discovered a reaction.");
    return true;
  }
  verifyPendingMovementQA(pending,prepared);
  check(windows.length === 1 && windows[0].id === pending.window.id && windows[0].status === "closed",
    "Expected the discovered reaction window to close exactly once.");
  const window = windows[0];
  if (used) {
    check(window.childResolutionIds.length === 1 && children.length > 0,"Missing reaction child footprint evidence.");
    for (const entry of children) {
      verifyInterruption(entry,prepared);
      check(entry.child?.id === window.childResolutionIds[0],"Captured child is not the discovered reaction child.");
      const targets = entry.child.targetFootprints;
      check(targets?.length === 1 && targets[0].target?.id === prepared.moverTokenId,
        "Reaction child must target the mover.");
      check(sameFootprint(targets[0].footprint,entry.logical),
        "Reaction child targetFootprints must use the last-completed logical footprint.");
      check(!sameFootprint(targets[0].footprint,entry.renderedFootprint),
        "Reaction child incorrectly targets the rendered origin.");
    }
  } else {
    check(prepared.mode === "decline" && window.declinedCandidateIds.length === 1
      && window.declinedCandidateIds[0] === window.offeredCandidateIds[0]
      && !window.childResolutionIds.length && !children.length,"Decline unexpectedly created a child or was not recorded.");
  }
  if (prepared.variant === "large-hex-decline") {
    check(prepared.mode === "decline","Large hex variant is decline-only.");
    check(evaluation.footprints.length === 4 && evaluation.footprints.every(f =>
      f.topology === "hex" && f.size === "large" && f.fields.length === 3),"Route lost its Large hex footprint.");
  }
  return true;
}

const positionKeys = ["x","y","elevation","width","height","depth","shape"];
export const position = token => Object.fromEntries(positionKeys.map(key => [key,token.toObject(true)[key]]).filter(([,value]) => value !== undefined));

export function checkedFootprint(adapter, token, point=position(token)) {
  const result = adapter.tokenToFootprint(token,{position:{...position(token),...point},strictOccupancy:true});
  check(result.ok && !result.diagnostics.length,`QA Token occupancy must match its full tactical footprint: ${JSON.stringify(result)}`);
  return result.footprint;
}

export function largeHexLayout(adapter, mover, reactor) {
  const a = checkedFootprint(adapter,mover), b = checkedFootprint(adapter,reactor);
  check(a.topology === "hex" && a.size === "large" && a.fields.length === 3,
    "Use a Large three-field hex mover.");
  const at = (token, from, field) => {
    const start = adapter.fieldToCenterPoint(from), end = adapter.fieldToCenterPoint(field);
    check(start.ok && end.ok,"Cannot map QA hex anchors to Scene coordinates.");
    return {x:Math.round(token.x+end.point.x-start.point.x),y:Math.round(token.y+end.point.y-start.point.y)};
  };
  // Fixed axial fixture: one logical step within reach, then leave on the second step.
  // Coordinates and occupied fields are verified by the existing tactical adapter.
  const route = [1,2,3].map(n => at(mover,a.anchor,{q:a.anchor.q+n,r:a.anchor.r}));
  const reactorPosition = at(reactor,b.anchor,{q:a.anchor.q+1,r:a.anchor.r-1});
  const observer = checkedFootprint(adapter,reactor,reactorPosition);
  const footprints = [a,...route.map(p => checkedFootprint(adapter,mover,p))];
  check(footprints.every(f => f.topology === "hex" && f.fields.length === 3)
    && footprints.map(f => footprintDistance(observer,f)).join(",") === "1,1,2,3",
    "Hex fixture must retain three fields and leave reach after its first logical step.");
  return {route,reactorPosition};
}
