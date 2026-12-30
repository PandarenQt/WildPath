import {test} from "node:test";
import assert from "node:assert/strict";
import {createRollModeOffers} from "../module/adapters/foundry-v14-roll-mode-offers.mjs";

// A sheet roll's roll-mode offers (Q72) between three clients: Ana's player rolls, the GM's client decides, Bo's player answers.
const plan = {ok: true, updates: {"system.resources.reaction.value": 0}};

/** `offers`: [value, payer, add?]; `answers`: each client's answers in turn, by user id; `stale`: the payer paid elsewhere meanwhile. */
function table({offers, answers = {}, stale = false, always = false, gmOnline = true, owner = true}) {
  const log = [];
  const clients = {};
  const user = (id, isGM = false) => ({id, isGM, active: true, query: async (_name, data) => clients[id].handleQuery(structuredClone(data), {user: users[current]})});
  const users = {ana: user("ana"), bo: user("bo"), gm: user("gm", true)};
  let current = "ana";
  let left = offers;
  const payers = Object.fromEntries(["ana", "bo", "ogre"].map(id => [`Actor.${id}`, {uuid: `Actor.${id}`, name: id,
    testUserPermission: asker => asker.isGM || (owner && (asker.id === id))}]));
  const token = {uuid: "Token.ana", actor: payers["Actor.ana"]};
  for ( const id of ["ana", "bo", "gm"] ) {
    const as = fn => async (...args) => { const before = current; current = id; try { return await fn(...args); } finally { current = before; } };
    const made = createRollModeOffers({game: {user: users[id], users: {activeGM: gmOnline ? users.gm : null, get: key => users[key]}},
      logger: {warn: () => log.push("warned")}, fromUuid: uuid => (uuid === token.uuid) ? token : payers[uuid] ?? null,
      optionsFor: () => {
        if ( !left.length ) return null;
        return {chooser: "target-controller", rollerName: "Ana", options: left.map(([value, payer, add]) => ({value, name: value, payerRef: `Actor.${payer}`,
          label: value, ...(add ? {add} : {}), ...(always ? {always} : {}), ...((payer === "ana") ? {} : {authority: (payer === "bo") ? {kind: "specific", userIds: ["bo", "gm"]} : {kind: "gm"}})}))};
      },
      prompt: async request => { log.push([id, request.payload.label, request.payload.options.map(option => option.value)]);
        if ( stale ) left = [];
        return answers[id]?.shift() ?? null; }});
    clients[id] = {offer: as(made.offer), handleQuery: as(made.handleQuery)};
  }
  return {log, roll: (modes = ["advantage"]) => clients.ana.offer({token, ability: null, skill: "stealth", save: null, modes})};
}

test("a bearer's player is asked before a player's sheet roll and makes it normal; declined or closed, it keeps its mode", async () => {
  const taken = table({offers: [["balance", "bo"]], answers: {bo: [{choices: {"roll-mode-offer": "balance"}}]}});
  assert.deepEqual(await taken.roll(), {mode: "normal", changed: [{mode: "normal", name: "balance"}]});
  assert.deepEqual(taken.log, [["bo", "WILDPATH.ROLLMODEOFFER.Advantage", ["balance", "keep"]]], "only its decider is asked");
  assert.equal(await table({offers: [["balance", "bo"]], answers: {bo: ["keep"]}}).roll(), null);
  assert.equal(await table({offers: [["balance", "bo"]]}).roll(), null, "closed");
  const plain = table({offers: [["balance", "bo"]]});
  assert.equal(await plain.roll([]), null);
  assert.deepEqual(plain.log, [], "a normal roll has nothing to cancel");
});

test("the roller and then the GM may each change one roll, the second asked about it as the first left it", async () => {
  const both = table({offers: [["luck", "ana", "advantage"], ["hex", "ogre", "disadvantage"]], answers: {ana: ["luck"], gm: ["hex"]}});
  assert.deepEqual(await both.roll([]), {mode: "normal", changed: [{mode: "advantage", name: "luck"}, {mode: "disadvantage", name: "hex"}]});
  assert.deepEqual(both.log.map(([id, label]) => [id, label]), [["ana", "WILDPATH.ROLLMODEOFFER.Normal"], ["gm", "WILDPATH.ROLLMODEOFFER.Advantage"]]);
});

test("a cancel is offered on the mode an earlier answer gave the roll, and not when it gave none", async () => {
  const offers = [["luck", "ana", "advantage"], ["balance", "bo"]];
  const taken = table({offers, answers: {ana: ["luck"], bo: ["balance"]}});
  assert.equal((await taken.roll([])).mode, "normal");
  assert.deepEqual(taken.log.map(([id, label]) => [id, label]), [["ana", "WILDPATH.ROLLMODEOFFER.Normal"], ["bo", "WILDPATH.ROLLMODEOFFER.Advantage"]]);
  const kept = table({offers, answers: {ana: ["keep"], bo: ["balance"]}});
  assert.equal(await kept.roll([]), null);
  assert.deepEqual(kept.log.map(([id]) => id), ["ana"]);
});

test("a feature set to Always is paid and used on a sheet roll without asking", async () => {
  const {log, roll} = table({offers: [["luck", "ana", "advantage"]], always: true});
  assert.deepEqual(await roll([]), {mode: "advantage", changed: [{mode: "advantage", name: "luck"}]});
  assert.deepEqual(log, []);
});

test("a feature spent while its bearer decided changes nothing; no GM, or a creature not the asker's, is offered nothing", async () => {
  const spent = table({offers: [["balance", "bo"]], answers: {bo: ["balance"]}, stale: true});
  assert.equal(await spent.roll(), null);
  assert.equal(await table({offers: [["balance", "bo"]], answers: {bo: ["balance"]}, gmOnline: false}).roll(), null);
  assert.equal(await table({offers: [["balance", "bo"]], answers: {bo: ["balance"]}, owner: false}).roll(), null);
});

test("what is taken is paid by its bearer once, and a failed write leaves the roll as it was", async () => {
  for ( const fails of [false, true] ) {
    const writes = [];
    const payer = {uuid: "Actor.ogre", testUserPermission: () => true, async update(data) { writes.push(data); if ( fails ) throw new Error("no"); }};
    const gm = {id: "gm", isGM: true};
    const told = [];
    const offers = createRollModeOffers({game: {user: gm, users: {activeGM: gm, get: () => gm}}, logger: {warn: () => {}},
      fromUuid: uuid => (uuid === "Token.t") ? {actor: payer} : payer, paid: (_actor, spent) => told.push(spent),
      optionsFor: () => ({chooser: "gm", rollerName: "Ogre", options: [{value: "balance", name: "Balance", payerRef: payer.uuid, label: "", plan}]}),
      prompt: async () => "balance"});
    const result = await offers.offer({token: {uuid: "Token.t"}, ability: "might", skill: null, save: null, modes: ["disadvantage"]});
    assert.equal(result?.mode ?? null, fails ? null : "normal");
    assert.deepEqual([writes.length, told.length], [1, fails ? 0 : 1]);
  }
});

test("the roll goes on when the GM leaves while it is asked, or when the GM answers nothing in time", async context => {
  context.mock.timers.enable({apis: ["setTimeout"]});
  const never = new Promise(() => {});
  const closed = [];
  const hooks = new Map();
  globalThis.Hooks = {on: (_name, fn) => { hooks.set(1, fn); return 1; }, off: (_name, id) => hooks.delete(id)};
  const gm = {id: "gm", isGM: true, active: true, query: () => never};
  const ana = {id: "ana", active: true};
  const make = (user, extra = {}) => createRollModeOffers({game: {user, users: {activeGM: gm, get: () => null}}, logger: {warn: () => {}}, fromUuid: () => null, optionsFor: () => null,
    prompt: () => never, close: request => closed.push(request), ...extra});
  const roll = {ability: "might", skill: null, save: null, modes: ["advantage"]};
  const asked = make(ana).offer({token: {uuid: "Token.t"}, ...roll});
  hooks.get(1)({id: "bo"}, false);
  hooks.get(1)(gm, false);
  assert.equal(await asked, null);
  assert.equal(hooks.size, 0, "its hook goes with it");
  delete globalThis.Hooks;
  const options = [{value: "balance", name: "Balance", payerRef: "Actor.ogre", label: "", authority: {kind: "gm"}}];
  const deciding = make(gm, {fromUuid: () => ({actor: {testUserPermission: () => true}}), optionsFor: () => ({chooser: "gm", rollerName: "Ana", options})})
    .handleQuery({tokenUuid: "Token.t", ...roll}, {user: ana});
  await new Promise(resolve => setImmediate(resolve));
  context.mock.timers.tick(120000);
  assert.equal(await deciding, null);
  assert.equal(closed.length, 1, "its window doesn't stay open to do nothing");
  // The same on the client of a player it was asked of by the GM's.
  const asking = make(ana).handleQuery({request: {id: "q"}}, {user: gm});
  context.mock.timers.tick(120000);
  assert.deepEqual([await asking, closed.at(-1).id], [null, "q"]);
});
