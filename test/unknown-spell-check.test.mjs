import {test} from "node:test";
import assert from "node:assert/strict";
import {unknownSpellCheck} from "../scripts/content/dnd5e-to-wildpath.mjs";
import {reportTests} from "../module/resolvers/foundry-multiplayer-runtime.mjs";
import {planStagedActionResolution, resumeStagedActionResolution} from "../module/resolvers/action-pipeline-resolver.mjs";
import {RESOLUTION_REQUEST_TYPES} from "../module/helpers/resolution-state.mjs";
import {afterCastFixture} from "./fixtures/action-runtime.mjs";
import {assertReads, valid} from "./fixtures/converter-reads.mjs";
import {packDocuments, srdItem} from "./fixtures/packed.mjs";

// The Hat of Many Spells: an unknown spell cast on a check, its one use spent on a success, its table rolled on a failure.
const POOL = "hat-of-many-spells-unknown-spell";
const hat = srdItem("hat-of-many-spells-unknown-spell");
const failed = hat.system.ruleElements.find(rule => rule.type === "Trigger").data;

/** The hat used with a slot of `level` and a check of `total`: what it left of its use and slots, and its completed Actions. */
async function used(t, {level=1, total, uses=1, slots=1}) {
  let scene = null;
  const run = await afterCastFixture(t, {definition: structuredClone(hat.system.definition), actions: [{...hat, id: hat._id}], trigger: {event: "turn.started"},
    slots, pools: [{id: "spell-slot.3", value: slots, max: 1}, {id: POOL, value: uses, max: 1}], playerTotal: total, playerNatural: total,
    configure: request => ({choices: Object.fromEntries(request.payload.requests.map(entry =>
      [entry.id, entry.options?.find(option => JSON.stringify(option).includes(`spell-slot.${level}`))?.value ?? entry.defaultValue]))}),
    prepare: given => { scene = given.scene; },
    onCompleted: (event, automation) => reportTests(event, {automation, fromUuid: async uuid => scene.tokens.find(token => token.uuid === uuid) ?? null})});
  const pools = Object.fromEntries(run.sourceActor.system.pools.map(({id, value}) => [id, value]));
  return {...run, left: [pools[POOL], pools["spell-slot.1"], pools["spell-slot.3"]], ran: run.completed.map(({state}) => state.actionDefinition.id)};
}

test("a success spends the hat's use and rolls nothing; a failure gives it back and rolls the table; the slot goes either way", async t => {
  const success = await used(t, {total: 11});
  assert.deepEqual([success.left, success.ran], [[0, 0, 1], [hat.system.definition.id]], JSON.stringify(success.declared));
  const failure = await used(t, {total: 10});
  assert.deepEqual([failure.left, failure.ran], [[1, 0, 1], [hat.system.definition.id, failed.action.id]]);
});

test("the DC is 10 plus the slot's level", async t => {
  assert.equal((await used(t, {level: 3, total: 12})).left[0], 1, "12 fails DC 13");
  assert.deepEqual((await used(t, {level: 3, total: 13})).left, [0, 1, 0]);
});

test("without a slot or its use, the hat is refused and costs nothing", async t => {
  for ( const [given, left] of [[{slots: 0}, [1, 0, 0]], [{uses: 0}, [0, 1, 1]]] ) {
    const run = await used(t, {total: 20, ...given});
    assert.deepEqual([run.left, run.ran], [left, []]);
  }
});

test("each result of the table is given or named", () => {
  valid(hat.system.definition);
  valid(failed.action);
  const given = total => {
    const plan = planStagedActionResolution({id: "resolution:hat", actorSystem: {resources: {}, pools: [{id: POOL, value: 0, max: 1}]},
      action: {id: "table", type: "action", name: "Table", system: {definition: failed.action}}, source: {actorId: "mage", tokenId: "token-mage"},
      targets: [{id: "mage", actorId: "mage", tokenId: "token-mage", disposition: "friendly"}]});
    const [request] = plan.state.pendingRequests;
    const {rollRequest} = request.payload;
    const {state} = resumeStagedActionResolution({state: plan.state, response: {resolutionId: plan.state.id, requestId: request.id,
      type: RESOLUTION_REQUEST_TYPES.ROLL, value: {requestId: rollRequest.id, resolutionId: plan.state.id, type: rollRequest.type, total}}});
    return state.mutationPlans.filter(entry => entry.type === "conditionEffect").map(({conditionId}) =>
      failed.action.effects.find(row => conditionId.endsWith(`:${row.id}`))?.name ?? conditionId).join();
  };
  const spell = name => `Hat of Many Spells: You cast a random spell: ${name}`;
  assert.deepEqual([5, 16, 50, 51, 66, 71].map(given),
    [spell("Enlarge/Reduce (enlarge effect)"), spell("Fireball"), spell("Stinking Cloud"), "stunned", "poisoned", "petrified"]);
  assert.match(given(100), /^Hat of Many Spells: You pull a magic item out of the hat\. Roll 1d6 /u);
  assert.equal(/@UUID|Reference\[|\[\[/u.test(JSON.stringify(failed.action)), false, "no Foundry link in a name");
});

test("the hat's table spells are no uses of it, and the check is read from its wording", () => {
  assert.deepEqual(packDocuments("srd-items").filter(item => item.name.startsWith("Hat of Many Spells")).map(item => item.name).sort(),
    ["Hat of Many Spells", "Hat of Many Spells (Unknown Spell)"]);
  assert.deepEqual(srdItem("hat-of-many-spells-dmgHatOfManySpel").flags.wildpath.grants, [hat._id]);
  const text = (check, rest) => `Once you decide on the spell, you must expend a spell slot of the spell's level. Then, to determine whether you cast the spell, `
    + `make ${check}. On a successful check, you cast the spell using its normal casting time, and you can't use this property again until you finish a ${rest}. `
    + "On a failed check, you fail to cast the spell and a random effect occurs instead, determined by rolling on the following table.";
  assertReads(unknownSpellCheck, {
    reads: [{text: text("an Intelligence (Arcana) check (DC 10 plus the spell's level)", "Short or Long Rest"),
      expected: {ability: "intellect", skill: "arcana", dc: 10, recovery: "shortRest"}},
    {text: text("a Wisdom (Religion) check (DC 12 plus the spell's level)", "Long Rest"),
      expected: {ability: "wits", skill: "religion", dc: 12, recovery: "longRest"}}],
    misses: [{name: "a set DC", text: text("an Intelligence (Arcana) check (DC 15)", "Long Rest")},
      {text: "Make an Intelligence (Arcana) check (DC 10 plus the spell's level). On a failed check, the scroll's spell is lost."}]});
});
