import {test} from "node:test";
import assert from "node:assert/strict";
import {createFoundryV14PromptAdapter} from "../module/adapters/foundry-v14-prompt-adapter.mjs";
import {createPromptViewModel} from "../module/helpers/prompt-view-models.mjs";
import {createResolutionState} from "../module/helpers/resolution-state.mjs";
import {coordinateResolutionPrompt} from "../module/resolvers/choice-coordinator.mjs";

function reactionRequest() {
  return {id: "request:reaction", resolutionId: "resolution:reaction", type: "reaction-choice",
    expectedResponseType: "reaction-choice", payload: {options: [
      {id: "candidate:A", label: "QA reaction Action", value: {decision: "use", candidateId: "candidate:A"}},
      {id: "decline", label: "Decline", value: {decision: "decline"}}
    ]}};
}

for ( const shape of ["object", "FormData"] ) {
  for ( const selection of ["candidate:A", "decline"] ) {
    test(`Foundry reaction prompt decodes ${selection} from ${shape} into the offered semantic value`, async () => {
      const request = reactionRequest();
      const view = createPromptViewModel(request);
      assert.deepEqual(JSON.parse(JSON.stringify(view)), view);
      assert.deepEqual(view.controls[0].options.map(option => option.value), request.payload.options.map(option => option.value));
      const adapter = createFoundryV14PromptAdapter({DialogV2: {async input({content, ok, buttons}) {
        assert.doesNotMatch(content, /<select|<option/);
        assert.deepEqual([ok, ...buttons].map(button => [button.label, button.default]), [["Decline", true], ["QA reaction Action", false]],
          "one button per option; declining has the focus, and Tab goes on to the reactions");
        return shape === "object" ? {"choice:choice": selection} : new Map([["choice:choice", selection]]);
      }}});
      const result = await adapter.request(request);
      assert.equal(result.ok, true);
      assert.deepEqual(result.value, request.payload.options.find(option => option.id === selection).value);
      assert.equal(result.value.choices, undefined);
      result.value.decision = "mutated";
      assert.equal(request.payload.options[0].value.decision, "use");
      assert.equal(view.controls[0].options[0].value.decision, "use");
    });
  }
}

test("Foundry reaction prompt rejects missing, unoffered, and JSON form selections", async () => {
  for ( const selection of [undefined, "candidate:unoffered", '{"decision":"use","candidateId":"candidate:A"}',
    {decision: "use", candidateId: "candidate:A"}] ) {
    const adapter = createFoundryV14PromptAdapter({DialogV2: {async input() {
      return selection === undefined ? {} : {"choice:choice": selection};
    }}});
    await assert.rejects(adapter.request(reactionRequest()), /offered reaction option/);
  }
});

test("a reaction's button answers at once and says what it costs, a pool by its creature's name for it, a spell slot as one slot; one of its own name or unknown is left out", async t => {
  const saved = {game: globalThis.game, CONFIG: globalThis.CONFIG};
  t.after(() => Object.assign(globalThis, saved));
  globalThis.CONFIG = {WILDPATH: {ECONOMY_RESOURCES: {"economy.reaction": {label: "Reaction"}}}};
  globalThis.game = {i18n: {localize: key => key, format: (key, data) => key.endsWith("SlotCost") ? `Level ${data.level} spell slot` : data.cost ? `${data.name} (${data.cost})` : `${data.name}'s ${key.endsWith("ChoiceOf") ? "choice" : "reaction"}`},
    actors: new Map([["hero", {name: "Hero", system: {pools: [{id: "spell-slot.1", label: "Level 1 spell slots"}, {id: "ki", label: "Focus Points"}, {id: "own", label: "Shield"}]}}]])};
  const request = reactionRequest();
  const [option, decline] = request.payload.options;
  Object.assign(option, {label: "Shield", metadata: {reactor: {actorId: "hero"}}, resources: [{resourceId: "economy.reaction", amount: 1},
    {resourceId: "spell-slot.1", amount: 1}, {resourceId: "ki", amount: 2}, {resourceId: "own", amount: 1}, {resourceId: "unknown", amount: 1}]});
  // Divine Smite costs a Bonus Action: it is no reaction.
  let title = null;
  const smite = {...option, resources: [{resourceId: "economy.bonusAction", amount: 1}]};
  await createFoundryV14PromptAdapter({DialogV2: {async input({window}) { title = window.title; return {"choice:choice": "decline"}; }}})
    .request({...request, payload: {options: [smite, decline]}});
  assert.equal(title, "Hero's choice");
  const slotted = {...option, id: "candidate:A:2", resources: [{resourceId: "economy.reaction", amount: 1}],
    metadata: {...option.metadata, slot: {label: "2nd-level slot", labelData: null}},
    value: {decision: "use", candidateId: "candidate:A", configuration: {choices: {slot: {paymentOptionId: "2"}}}}};
  const named = {...slotted, id: "candidate:A:3", metadata: {...option.metadata, slot: {label: "Level 3 spell slots", labelData: null, resourceId: "spell-slot.3"}}};
  // Whatever the order offered, declining comes first.
  request.payload.options = [decline, option, slotted, named];
  const answer = pick => createFoundryV14PromptAdapter({DialogV2: {async input({ok, buttons, window}) {
    const all = [ok, ...buttons];
    assert.equal(window.title, "Hero's reaction", "a user with two creatures knows whose it is");
    assert.deepEqual(all.map(button => button.label), ["Decline", "Shield (Reaction, Level 1 spell slot, Focus Points ×2)", "Shield (Reaction, 2nd-level slot)", "3"]);
    assert.deepEqual(all.map(button => button.class), ["decline", "", "", "slot"], "the style puts it below them; a reaction's further slots stand beside it");
    assert.equal(all[3].tooltip, "Shield (Reaction, Level 3 spell slot)", "said in full to a screen reader");
    return all[pick].callback();
  }}}).request(request);
  assert.deepEqual((await answer(1)).value, {decision: "use", candidateId: "candidate:A"});
  assert.deepEqual((await answer(2)).value, slotted.value, "the slot goes with it");
  assert.deepEqual((await answer(3)).value, named.value);
  assert.deepEqual((await answer(0)).value, {decision: "decline"});
});

test("a d20 offer answers with its button as its list did, and a choice with nothing to keep stays a list", async () => {
  const request = {id: "request:offer", resolutionId: "resolution:offer", type: "choice", expectedResponseType: "choice",
    payload: {id: "roll-mode-offer", label: "About to roll", defaultValue: "keep",
      options: [{value: "luck", label: "Lucky"}, {value: "keep", label: "Let it roll"}]}};
  const press = pick => createFoundryV14PromptAdapter({DialogV2: {async input({ok, buttons}) { return [ok, ...buttons][pick].callback(); }}}).request(request);
  assert.deepEqual((await press(0)).value, {choices: {"roll-mode-offer": "keep"}});
  assert.deepEqual((await press(1)).value, {choices: {"roll-mode-offer": "luck"}});
  const list = {...request, payload: {...request.payload, defaultValue: "luck", options: [{value: "luck", label: "Lucky"}, {value: "other", label: "Other"}]}};
  await createFoundryV14PromptAdapter({DialogV2: {async input({content, buttons}) {
    assert.match(content, /<select/u);
    assert.equal(buttons.length, 0);
    return {"choice:roll-mode-offer": "other"};
  }}}).request(list);
});

test("Foundry reaction prompt uses the offered value even when presentation ID and label differ", async () => {
  const request = reactionRequest();
  request.payload.options[0].id = "visible-option:A";
  request.payload.options[0].label = "Decline";
  const adapter = createFoundryV14PromptAdapter({DialogV2: {async input() {
    return {"choice:choice": "visible-option:A"};
  }}});
  assert.deepEqual((await adapter.request(request)).value, {decision: "use", candidateId: "candidate:A"});
});

test("unoffered Foundry reaction selection fails through ChoiceCoordinator without consuming the request", async () => {
  const request = reactionRequest();
  const state = createResolutionState({id: request.resolutionId, pendingRequests: [request]});
  let resumed = false;
  const result = await coordinateResolutionPrompt({state,
    resume: () => { resumed = true; throw new Error("Invalid option must never resume."); },
    promptPorts: [createFoundryV14PromptAdapter({DialogV2: {async input() {
      return {"choice:choice": "candidate:unoffered"};
    }}})]});
  assert.equal(result.ok, false);
  assert.equal(result.code, "PROMPT_PORT_FAILURE");
  assert.match(result.reason, /offered reaction option/);
  assert.equal(resumed, false);
  assert.deepEqual(result.state.pendingRequests, state.pendingRequests);
  assert.deepEqual(result.state.requestResponses, {});
});

test("Foundry reaction prompt dismissal remains cancellation and generic choice retains its ID response", async () => {
  const request = reactionRequest();
  const cancelled = await createFoundryV14PromptAdapter({DialogV2: {async input() { return null; }}}).request(request);
  assert.equal(cancelled.ok, false);
  assert.equal(cancelled.status, "cancelled");
  const generic = await createFoundryV14PromptAdapter({DialogV2: {async input() {
    return {"choice:choice": "candidate:A"};
  }}}).request({...request, type: "choice"});
  assert.deepEqual(generic.value, {choices: {choice: "candidate:A"}});
});
