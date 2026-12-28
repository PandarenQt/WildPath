import assert from "node:assert/strict";
import {answerRoll} from "./roll-reply.mjs";

/** What a paused Action waits for, each request's id without its resolution's. */
export const pendingIds = state => state.pendingRequests.map(entry => entry.id.replace(`request:${state.id}:`, ""));

/** The state after answering the pending request `suffix` names; the test fails when it is not asked for or refused. */
export function answer(state, suffix, value, {services}={}) {
  const request = state.pendingRequests.find(entry => entry.id === `request:${state.id}:${suffix}`);
  assert.ok(request, `${suffix} is asked for (pending: ${pendingIds(state)})`);
  const resumed = answerRoll(state, value, {request, services});
  assert.equal(resumed.ok, true, JSON.stringify(resumed.state.errors));
  return resumed.state;
}
