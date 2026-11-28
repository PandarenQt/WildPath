import {test} from "node:test";
import assert from "node:assert/strict";
import {prepareTargetMutationCommitOperations} from "../module/resolvers/target-mutation-commit-resolver.mjs";
import {executeResolutionTransaction} from "../module/resolvers/resolution-transaction-resolver.mjs";

// A creature Hasted, and an Action whose condition delta ends Haste, then another write of the same Action.
function hastedCreature() {
  const actor = {id: "pc", uuid: "Actor.pc", effects: [], deleted: [], restored: [],
    async createEmbeddedDocuments(_name, documents, operation={}) {
      actor.restored.push(operation);
      const made = documents.map(data => effect(data));
      actor.effects.push(...made);
      return made;
    }};
  const effect = data => {
    const document = {...structuredClone(data), parent: actor,
      toObject: () => structuredClone(data),
      async delete(operation={}) {
        actor.deleted.push(operation);
        actor.effects = actor.effects.filter(candidate => candidate !== document);
        return true;
      }};
    return document;
  };
  actor.effects.push(effect({id: "haste", type: "condition", name: "Hasted", statuses: ["hasted"], system: {type: "hasted", level: null}, flags: {}}));
  return actor;
}

async function endHaste({laterWrite}) {
  const actor = hastedCreature();
  const ended = [];
  const previous = globalThis.game;
  // The dispatcher the runtime puts on game.wildpath (its onEffectDeleted runs the effect's effect.ended Triggers).
  globalThis.game = {wildpath: {automation: {onEffectDeleted: async (effect, options) => { ended.push([effect.id, options]); return []; }}}};
  try {
    const prepared = prepareTargetMutationCommitOperations({authority: true, targetActors: {"actor:pc": actor},
      mutationPlans: [{type: "conditionEffect", targetRef: "actor:pc", target: {id: "pc", actorId: "pc"},
        plan: {type: "conditionEffect", conditionId: "hasted", levels: -1, action: "delete", definition: {}, metadata: {}}}]});
    const endedDuringCommit = [];
    const later = {id: "source:0:resourcePayment", type: "resourcePayment",
      commit: async () => { endedDuringCommit.push(ended.length); return laterWrite(); }};
    const transaction = await executeResolutionTransaction({operations: [...prepared.operations, later]});
    return {actor, ended, endedDuringCommit, transaction};
  } finally {
    globalThis.game = previous;
  }
}

test("an effect a condition delta ends inside a transaction runs its effect.ended Actions once the transaction commits", async () => {
  const {actor, ended, endedDuringCommit, transaction} = await endHaste({laterWrite: async () => true});
  assert.equal(transaction.ok, true);
  assert.deepEqual(actor.deleted, [{wildpath: {endsAfterCommit: true}}], "the deletion the active GM's own hook leaves to the commit");
  assert.deepEqual(endedDuringCommit, [0], "nothing ran while the transaction was still writing");
  assert.deepEqual(ended, [["haste", {}]], "Haste's lethargy, once, after the commit");
});

test("an effect a condition delta ended is restored by a rollback and its effect.ended Actions never run", async () => {
  const {actor, ended, transaction} = await endHaste({laterWrite: async () => false});
  assert.equal(transaction.ok, false);
  assert.deepEqual(actor.deleted, [{wildpath: {endsAfterCommit: true}}], "a deletion the active GM's own hook does not run");
  assert.deepEqual(actor.effects.map(effect => effect.id), ["haste"], "Haste is back");
  assert.deepEqual(actor.restored, [{wildpath: {rollback: true}}], "restored as a rollback, no new effect");
  assert.deepEqual(ended, [], "no lethargy while Haste is restored");
});
