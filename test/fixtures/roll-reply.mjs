import {resumeStagedActionResolution} from "../../module/resolvers/action-pipeline-resolver.mjs";

/** What comes of rolling `natural` (`total` with its bonuses) for the first pending roll. */
export function rollReply(state, natural, total=natural) {
  const [request] = state.pendingRequests;
  const {id: requestId, type} = request.payload.rollRequest;
  return resumeStagedActionResolution({state, response: {resolutionId: state.id, requestId: request.id, type: request.type,
    value: {requestId, resolutionId: state.id, type, natural, total}}});
}
