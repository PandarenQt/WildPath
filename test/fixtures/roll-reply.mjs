import {resumeStagedActionResolution} from "../../module/resolvers/action-pipeline-resolver.mjs";

/** What comes of answering `request`: a roll's fields as its full RollResult, anything else as it is. */
export function answerRoll(state, value, {request=state.pendingRequests[0], services}={}) {
  const roll = request.payload?.rollRequest;
  return resumeStagedActionResolution({state, services, response: {resolutionId: state.id, requestId: request.id, type: request.type,
    value: roll ? {requestId: roll.id, resolutionId: state.id, type: roll.type, ...value} : value}});
}

/** What comes of rolling `natural` (`total` with its bonuses) for the first pending roll. */
export const rollReply = (state, natural, total=natural) => answerRoll(state, {natural, total});
