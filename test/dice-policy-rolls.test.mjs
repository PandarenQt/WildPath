import {test} from "node:test";
import assert from "node:assert/strict";
import {diceTerms, rollFromTerms} from "./fixtures/foundry-dice-terms.mjs";

// Rolls outside an Action (Hit Dice, Recharge, Portent) answered by the dice policy, as an Action's are: physical dice typed
// into the roll prompt, digital dice rolled by Foundry. Only the globals needed to import the real Actor class.
globalThis.Actor = class {};
globalThis.foundry = {
  documents: {Combat: class {}, Combatant: class { _getInitiativeFormula() { return "1d20"; } async _preUpdate() {} }},
  data: {fields: {}, ActiveEffectTypeDataModel: class {}},
  utils: {isEmpty: value => Object.keys(value).length === 0, randomID: () => "abc", escapeHTML: value => value,
    mergeObject: (original, other) => Object.assign(original, other)},
  dice: {terms: diceTerms}
};
Math.clamp = (value, min, max) => Math.min(Math.max(value, min), max);
const {default: WildPathActor} = await import("../module/documents/actor.mjs");
const {getCombatTurnStartLifecycleEvents} = await import("../module/helpers/combat.mjs");
const {simpleFormulaBounds} = await import("../module/helpers/rolls.mjs");
const {answerRollLocally} = await import("../module/resolvers/multiplayer-action-coordinator.mjs");
const {createPhysicalDiceProvider} = await import("../module/resolvers/roll-provider-resolver.mjs");
const {createFoundryDigitalRollProvider} = await import("../module/adapters/foundry-digital-roll-provider.mjs");
const {createTestPromptAdapter} = await import("../module/adapters/test-prompt-adapter.mjs");
const {rollPortentDice} = await import("../module/adapters/foundry-v14-portent.mjs");
const {default: WildPathCombat} = await import("../module/documents/combat.mjs");
const {default: WildPathCombatant} = await import("../module/documents/combatant.mjs");
const {chooseAbilityScores} = await import("../module/applications/ability-scores.mjs");

// The table's dice: digital dice roll their highest; physical ones are what `typed` answers, in order.
function table({policy, typed=[], rulesVersion="2024"}) {
  const asked = [];
  const titles = [];
  const posted = [];
  const created = [];
  globalThis.ChatMessage = {getSpeaker: ({token}={}) => (token ? {token: token.id} : {}), create: async (data, options) => { created.push({data, options}); }};
  globalThis.Roll = class Roll {
    static fromData(data) { return Object.assign(new Roll(data.formula), data); }
    static fromTerms(terms) { return rollFromTerms(Roll, terms); }
    constructor(formula) { this.formula = formula; }
    async evaluate() {
      this.total = Number.isFinite(Number(this.formula)) ? Number(this.formula) : simpleFormulaBounds(this.formula).max;
      // A d20 test's natural die (a digital initiative roll reads it).
      this.dice = String(this.formula).includes("d20") ? [{faces: 20, number: 1, results: [{result: 20, active: true}]}] : [];
      return this;
    }
    toJSON() { return {formula: this.formula, total: this.total, dice: this.dice}; }
    async toMessage(data, options) { posted.push({formula: this.formula, total: this.total, flavor: data.flavor, speaker: data.speaker, options}); return {...data}; }
  };
  const prompt = createTestPromptAdapter({queue: typed});
  const providers = [createFoundryDigitalRollProvider(), createPhysicalDiceProvider()];
  const game = {i18n: {localize: key => key, format: (key, data) => `${key}:${JSON.stringify(data)}`},
    settings: {get: (scope, key) => (key === "rulesVersion" ? rulesVersion : null)},
    wildpath: {requestRoll: (rollRequest, {title}={}) => {
      asked.push(rollRequest);
      titles.push(title);
      return answerRollLocally({rollRequest, title, promptPorts: [prompt], rollProviders: providers,
        context: {providerId: policy === "physical" ? "physical-dice" : "foundry-digital"}});
    }}};
  globalThis.game = game;
  return {game, asked, titles, posted, created};
}

function creature({fortitude=10, pools=[], items=[], grants=[]}={}) {
  const source = {system: {pools: structuredClone(pools)}};
  const actor = Object.assign(new WildPathActor(), {id: "spender", uuid: "Actor.spender", name: "Ana",
    effects: [], items, statuses: new Set(), flags: {}, updates: [],
    system: {abilities: {fortitude: {value: fortitude}}, resources: {health: {value: 5, max: 40}}, pools: structuredClone(pools)},
    toObject: () => structuredClone(source),
    getGrantedResources: () => grants,
    async applyConditionTriggers() { return {ok: true}; },
    async update(updates) { this.updates.push(structuredClone(updates)); }});
  return actor;
}

test("Hit Dice with physical dice: the roller types the total, each die floored where the rules floor its healing", async () => {
  const {asked, posted} = table({policy: "physical", typed: [{total: 9}]});
  // Fortitude 4 (-3): a die heals at least 1, so each counts as at least 4. Rolled 1 and 5: typed 4 + 5.
  const actor = creature({fortitude: 4, pools: [{id: "hit-die.d8", value: 3, max: 3}]});
  assert.equal(await actor.spendHitDice({8: 2}), 3, "1 + 2");
  assert.deepEqual([asked[0].formula, asked[0].type], ["2d8min4", "healing"]);
  assert.deepEqual(actor.updates[0]["system.pools"], [{id: "hit-die.d8", value: 1, max: 3}]);
  assert.equal(actor.updates[0]["system.resources.health.value"], 8);
  assert.equal(posted[0].formula, "9", "the typed roll's card shows its total");

  const digital = table({policy: "digital"});
  assert.equal(await creature({fortitude: 14, pools: [{id: "hit-die.d8", value: 3, max: 3}]}).spendHitDice({8: 2}), 20,
    "digital dice: 16 + 2 + 2");
  assert.equal(digital.posted[0].formula, "2d8", "rolled as the dice");

  table({policy: "physical", typed: [{ok: false, status: "cancelled"}]});
  const closed = creature({pools: [{id: "hit-die.d8", value: 3, max: 3}]});
  assert.equal(await closed.spendHitDice({8: 1}), 0, "closed unrolled: nothing healed");
  assert.deepEqual(closed.updates, [], "and no Hit Die spent");

  // Closing the first size's prompt backs out: the next size is not asked for.
  const backing = table({policy: "physical", typed: [{ok: false, status: "cancelled"}, {total: 4}]});
  const multiclass = creature({pools: [{id: "hit-die.d6", value: 1, max: 1}, {id: "hit-die.d10", value: 1, max: 1}]});
  assert.equal(await multiclass.spendHitDice({10: 1, 6: 1}), 0);
  assert.deepEqual([backing.asked.length, multiclass.updates], [1, []]);
});

test("Hit Die outcomes on a rest: maximum heals unrolled with a chat line, double doubles the rolled healing", async () => {
  const outcomes = list => domains => (domains.includes("healing.hitDie") ? list.map(outcome => ({outcome})) : []);
  const full = table({policy: "physical", typed: [{total: 2}]});
  const potion = Object.assign(creature({fortitude: 14, pools: [{id: "hit-die.d8", value: 3, max: 3}]}), {getRollOutcomes: outcomes(["maximum"])});
  assert.equal(await potion.spendHitDice({8: 2}), 20, "8 + 2 a die, nothing asked");
  assert.deepEqual([full.asked.length, full.posted.length, full.created.length], [0, 0, 1]);
  assert.match(full.created[0].data.content, /WILDPATH\.REST\.HitDice.*"amount":20/);
  assert.deepEqual([potion.updates[0]["system.pools"], potion.updates[0]["system.resources.health.value"]],
    [[{id: "hit-die.d8", value: 1, max: 3}], 25]);

  const twice = table({policy: "physical", typed: [{total: 5}]});
  const periapt = Object.assign(creature({fortitude: 14, pools: [{id: "hit-die.d8", value: 3, max: 3}]}),
    {getRollOutcomes: outcomes(["double", "double"])});
  assert.equal(await periapt.spendHitDice({8: 1}), 14, "(5 + 2) x 2, two doubles once");
  assert.deepEqual([twice.asked[0].formula, twice.created.length], ["1d8", 0]);

  // Each die rolled twice, the higher kept, and none below a 3 (the 1 a 2024 die heals at least is lower still).
  const lucky = table({policy: "physical", typed: [{total: 9}, {total: 9}]});
  const both = list => Object.assign(creature({fortitude: 14, pools: [{id: "hit-die.d8", value: 3, max: 3}]}),
    {getRollOutcomes: domains => (domains.includes("healing.hitDie") ? list : [])});
  assert.equal(await both([{outcome: "roll-twice"}, {outcome: "minimum-die", threshold: 3}]).spendHitDice({8: 2}), 13, "9 + 2 + 2");
  assert.equal(await both([{outcome: "minimum-die", threshold: 3}]).spendHitDice({8: 2}), 13);
  assert.deepEqual(lucky.asked.map(({formula}) => formula), ["2d8min3kh + 2d8min3kh", "2d8min3"]);

  // Beacon of Hope's `maximum` on `healing.received` maximizes them too; its write says it is a rest's Hit Dice.
  const hopeful = table({policy: "physical", typed: [{total: 2}]});
  const beacon = Object.assign(creature({fortitude: 14, pools: [{id: "hit-die.d8", value: 3, max: 3}]}),
    {getRollOutcomes: domains => (domains.includes("healing.received") ? [{outcome: "maximum"}] : [])});
  let operation = null;
  beacon.update = async function(updates, options) { this.updates.push(structuredClone(updates)); operation = options; };
  assert.equal(await beacon.spendHitDice({8: 1}), 10, "8 + 2, nothing asked");
  assert.deepEqual([hopeful.asked.length, operation], [0, {wildpath: {hitDice: true}}]);
});

test("Recharge is rolled by the GM with the table's dice: a typed d6 recharges; closed unrolled it stays spent", async () => {
  const recharging = async typed => {
    const {posted} = table({policy: "physical", typed});
    const actor = creature({pools: [{id: "fire-breath", value: 0, max: 1}], grants: [{id: "fire-breath", label: "Fire Breath", recharge: 5}]});
    const combat = {id: "combat", round: 1, turn: 0};
    // Its turn's Token, on a Scene the GM may not be viewing.
    const combatant = {id: "combatant", _id: "combatant", actor, actorId: actor.id, parent: combat, token: {id: "fighting-token"}};
    Object.assign(combat, {turns: [combatant], combatants: new Map([["combatant", combatant]]), combatant});
    const context = {round: 1, turn: 0, skipped: false};
    const result = await actor.startTurn({combat, combatant, context, events: getCombatTurnStartLifecycleEvents(combat, combatant, context)});
    assert.equal(result.ok, true);
    return {posted, pools: result.updates["system.pools"] ?? null};
  };
  const ready = await recharging([{total: 5}]);
  assert.deepEqual(ready.pools, [{id: "fire-breath", value: 1, max: 1}]);
  assert.match(ready.posted[0].flavor, /^WILDPATH\.RECHARGE\.Recharged/u);
  assert.deepEqual(ready.posted[0].options, {messageMode: "gm"});
  assert.deepEqual(ready.posted[0].speaker, {token: "fighting-token"}, "its turn's Token speaks, not one on the GM's canvas");

  const spent = await recharging([{total: 4}]);
  assert.equal(spent.pools, null, "a typed 4 does not recharge it");
  assert.match(spent.posted[0].flavor, /^WILDPATH\.RECHARGE\.Spent/u);

  const closed = await recharging([{ok: false, status: "cancelled"}]);
  assert.deepEqual([closed.pools, closed.posted], [null, []], "nothing rolled, nothing told");
});

function startTurn(actor) {
  const combat = {id: "combat", round: 1, turn: 0};
  const combatant = {id: "combatant", _id: "combatant", actor, actorId: actor.id, parent: combat};
  Object.assign(combat, {turns: [combatant], combatants: new Map([["combatant", combatant]]), combatant});
  const context = {round: 1, turn: 0, skipped: false};
  return actor.startTurn({combat, combatant, context, events: getCombatTurnStartLifecycleEvents(combat, combatant, context)});
}

test("a dead creature's turn starts with no recharge roll and no condition damage (Burning)", async () => {
  const started = async statuses => {
    const {posted} = table({policy: "physical", typed: [{total: 6}]});
    let burned = 0;
    const actor = Object.assign(creature({pools: [{id: "fire-breath", value: 0, max: 1}], grants: [{id: "fire-breath", label: "Fire Breath", recharge: 5}]}),
      {statuses: new Set(statuses), applyConditionTriggers: async () => { burned++; }});
    assert.equal((await startTurn(actor)).ok, true);
    return [posted.length, burned];
  };
  assert.deepEqual(await started(["burning"]), [1, 1]);
  assert.deepEqual(await started(["burning", "dead"]), [0, 0]);
});

test("Recharge is asked for after the turn's refills are written, named for its creature, and keeps what changed meanwhile", async () => {
  const {game, titles} = table({policy: "physical", typed: [{total: 6}]});
  const actor = creature({pools: [{id: "action", value: 0, max: 1, recovery: "turn"}, {id: "fire-breath", value: 0, max: 1},
    {id: "spell", value: 2, max: 2}], grants: [{id: "fire-breath", label: "Fire Breath", recharge: 5}]});
  const source = {system: {pools: structuredClone(actor.system.pools)}};
  actor.toObject = () => structuredClone(source);
  actor.update = async function(updates) {
    this.updates.push(structuredClone(updates));
    if ( updates["system.pools"] ) source.system.pools = this.system.pools = structuredClone(updates["system.pools"]);
  };
  const ask = game.wildpath.requestRoll;
  let written = null;
  game.wildpath.requestRoll = (request, options) => {
    written = structuredClone(actor.updates);
    source.system.pools[2].value = 1; // a slot spent while the GM's prompt is open
    return ask(request, options);
  };
  await startTurn(actor);
  assert.equal(written[0]["system.pools"][0].value, 1, "the Action is back before the prompt");
  assert.deepEqual(actor.updates.at(-1)["system.pools"].map(pool => pool.value), [1, 1, 1], "recharged, the slot still spent");
  assert.equal(titles[0], 'WILDPATH.ROLL.Whose:{"name":"Ana","roll":"Fire Breath"}');
});

// What the create hook does for an effect that grants a pool (Hasted): a record sync started and not awaited. Each write
// lands a round trip after it is sent, in the order sent, as the server answers.
function racingSync(actor) {
  const source = actor.toObject(true);
  actor.toObject = () => structuredClone(source);
  actor.update = async function(updates) {
    this.updates.push(structuredClone(updates));
    await new Promise(resolve => setTimeout(resolve, 0));
    if ( updates["system.pools"] ) source.system.pools = this.system.pools = structuredClone(updates["system.pools"]);
  };
  actor.getGrantedResources = () => [{id: "hasted", label: "Hasted", maximum: 1, recovery: "none"}];
  void actor.syncItemRecords();
  return source;
}

test("a Hit Die spend, a turn start and a rest begun while a record sync is landing keep the pool it stores", async () => {
  table({policy: "digital"});
  const stored = source => source.system.pools.map(pool => [pool.id, pool.value]);

  const spender = creature({pools: [{id: "hit-die.d8", value: 2, max: 2}]});
  const spent = racingSync(spender);
  await spender.spendHitDice({8: 1});
  await spender.recordsSettled();
  assert.deepEqual(stored(spent), [["hit-die.d8", 1], ["hasted", 1]], "the Hit Die is spent and Hasted kept");

  const fighter = creature({pools: [{id: "action", value: 0, max: 1, recovery: "turn"}]});
  const turned = racingSync(fighter);
  await startTurn(fighter);
  assert.deepEqual(stored(turned), [["action", 1], ["hasted", 1]], "the sync's write does not erase the turn's refill");

  const rester = creature({pools: [{id: "focus", value: 0, max: 3, recovery: "shortRest"}]});
  const rested = racingSync(rester);
  await rester.rest("shortRest");
  assert.deepEqual(stored(rested), [["focus", 3], ["hasted", 1]], "the rest's refill keeps Hasted");
});

test("a granted pool's start of dice is rolled once by the table's dice, from an Item not yet attuned; closed unrolled it waits", async () => {
  // A Helm of Brilliance not yet attuned (its rules don't count yet: no active grant), whose diamonds are 1d10 of 10.
  const helm = {id: "helm", uuid: "Actor.spender.Item.helm", name: "Helm", type: "gear", flags: {}, system: {attunement: "required",
    ruleElements: [{schemaVersion: 1, id: "diamonds", type: "GrantResource", data: {resourceId: "diamonds", label: "Diamonds", maximum: 10,
      recovery: "none", current: {type: "dice", number: 1, faces: 10}}}]}};
  const owner = typed => {
    const tabled = table({policy: "physical", typed});
    const actor = creature({items: [helm]});
    const source = {system: {pools: []}};
    actor.toObject = () => structuredClone(source);
    actor.update = async function(updates) {
      this.updates.push(structuredClone(updates));
      if ( updates["system.pools"] ) source.system.pools = structuredClone(updates["system.pools"]);
    };
    return {...tabled, actor, source};
  };
  const {asked, posted, actor, source} = owner([{total: 7}]);
  await actor.syncItemRecords();
  assert.deepEqual(asked.map(request => request.formula), ["1d10"]);
  assert.deepEqual(source.system.pools, [{id: "diamonds", label: "Diamonds", base: 0, bonus: 0, max: 10, value: 7, recovery: "none"}]);
  assert.equal(posted[0].flavor, 'WILDPATH.RESOURCES.Rolled:{"name":"Diamonds","amount":7}');
  assert.deepEqual(posted[0].options, {messageMode: "gm"});
  await actor.syncItemRecords();
  assert.deepEqual([asked.length, actor.updates.length], [1, 1], "rolled once: a later sync keeps it");
  assert.deepEqual(actor.grantedPoolsMissing([]), [], "nor does a sync's unrolled path store it");

  const closed = owner([{ok: false, status: "cancelled"}, {total: 4}]);
  await closed.actor.syncItemRecords();
  assert.deepEqual([closed.source.system.pools, closed.posted], [[], []], "closed unrolled: nothing stored or told");
  await closed.actor.syncItemRecords();
  assert.deepEqual(closed.source.system.pools.map(pool => pool.value), [4], "asked again at the next sync");

  // An active grant (an effect's) rolls the same way, and a roll above its maximum stops there.
  const capped = owner([{total: 9}]);
  capped.actor.items = [];
  capped.actor.getGrantedResources = () => [{id: "sparks", label: "Sparks", maximum: 5, recovery: "longRest",
    roll: {type: "dice", number: 1, faces: 10}}];
  await capped.actor.syncItemRecords();
  assert.deepEqual(capped.source.system.pools.map(pool => [pool.id, pool.value, pool.max, pool.recovery]), [["sparks", 5, 5, "longRest"]]);
});

// A creature whose pool writes are stored, as the server would.
function storing(actor, pools=[]) {
  const source = {system: {pools: structuredClone(pools)}};
  actor.toObject = () => structuredClone(source);
  actor.update = async function(updates) {
    this.updates.push(structuredClone(updates));
    if ( updates["system.pools"] ) source.system.pools = structuredClone(updates["system.pools"]);
  };
  return source;
}

test("a rolled start's prompt waits outside the pool-write queue: asked once, a spend meanwhile kept, nothing stored for an Item gone", async () => {
  const sparks = [{id: "sparks", label: "Sparks", maximum: 10, recovery: "none", roll: {type: "dice", number: 1, faces: 10}}];
  const open = () => {
    const tabled = table({policy: "physical", typed: [{total: 6}, {total: 2}]});
    // The prompt stays open until `answer` is called.
    let answer;
    const answered = new Promise(resolve => { answer = resolve; });
    const ask = tabled.game.wildpath.requestRoll;
    tabled.game.wildpath.requestRoll = async (...args) => { await answered; return ask(...args); };
    const actor = creature({grants: sparks});
    const source = storing(actor, [{id: "action", value: 1, max: 1}]);
    return {...tabled, actor, source, answer};
  };

  const {asked, actor, source, answer} = open();
  const first = actor.syncItemRecords();
  const second = actor.syncItemRecords();
  await actor.updatePools({action: 0}); // resolves with the prompt still open
  assert.deepEqual(source.system.pools, [{id: "action", value: 0, max: 1}], "the spend is not held up by the prompt");
  answer();
  await Promise.all([first, second]);
  assert.equal(asked.length, 1, "a second sync while the prompt is open does not ask again");
  assert.deepEqual(source.system.pools.map(pool => [pool.id, pool.value]), [["action", 0], ["sparks", 6]], "the spend kept beside the roll");

  // Its grant gone while the prompt was open (the Item removed): rolled, but not stored.
  const gone = open();
  const pending = gone.actor.storeRolledPools();
  await new Promise(resolve => setTimeout(resolve, 0));
  gone.actor.getGrantedResources = () => [];
  gone.answer();
  await pending;
  assert.deepEqual(gone.source.system.pools.map(pool => pool.id), ["action"]);
});

test("an Actor created with an effect's rolled grant rolls it on creation, for its creating user only", async () => {
  const {asked} = table({policy: "physical", typed: [{total: 3}]});
  globalThis.game.user = {id: "me"};
  const parent = Object.getPrototypeOf(WildPathActor.prototype);
  parent._onCreate = () => {};
  try {
    // A boon effect's grant: no Item holds it, so no Item hook would roll it.
    const made = userId => {
      const actor = creature({grants: [{id: "boon", label: "Boon", maximum: 4, recovery: "none", roll: {type: "dice", number: 1, faces: 4}}]});
      const source = storing(actor);
      // What the hook started, to await it.
      let started = null;
      actor.storeRolledPools = function() { return (started = WildPathActor.prototype.storeRolledPools.call(this)); };
      actor._onCreate({}, {}, userId);
      return {source, started};
    };
    assert.equal(made("someone-else").started, null, "another user's creation rolls nothing here");
    const mine = made("me");
    await mine.started;
    assert.deepEqual([asked.length, mine.source.system.pools.map(pool => [pool.id, pool.value])], [1, [["boon", 3]]]);
  } finally { delete parent._onCreate; }
});

test("Portent's foretelling rolls with physical dice: each d20 typed on its own, the old dice lost even when one is closed", async () => {
  const feature = {name: "Portent", system: {active: true}, flags: {wildpath: {portentDice: 2}}};
  const {game, asked, titles, created} = table({policy: "physical", typed: [{total: 14}, {total: 3}]});
  const diviner = creature({items: [feature]});
  await rollPortentDice(diviner, game);
  assert.deepEqual(asked.map(request => request.formula), ["1d20", "1d20"]);
  assert.equal(titles[0], 'WILDPATH.ROLL.Whose:{"name":"Ana","roll":"WILDPATH.PORTENT.Title"}', "a GM's Party Rest says whose dice");
  assert.deepEqual(diviner.updates[0], {"flags.wildpath.portent": {1: 14, 2: 3, 3: 0}, "flags.wildpath.portentTurn": null});
  assert.deepEqual(created[0].data.rolls.map(roll => roll.total), [14, 3], "one card with both rolls");
  assert.deepEqual(created[0].options, {messageMode: "gm"});

  const closed = table({policy: "physical", typed: [{total: 17}, {ok: false, status: "cancelled"}]});
  const hasty = creature({items: [feature]});
  await rollPortentDice(hasty, closed.game);
  assert.deepEqual(hasty.updates[0]["flags.wildpath.portent"], {1: 17, 2: 0, 3: 0}, "the closed one is not rolled");

  const digital = table({policy: "digital"});
  const rolled = creature({items: [feature]});
  await rollPortentDice(rolled, digital.game);
  assert.deepEqual(rolled.updates[0]["flags.wildpath.portent"], {1: 20, 2: 20, 3: 0}, "digital dice roll each d20");
});

test("Initiative set where there was none counts as rolled; a later change does not", async () => {
  const fighter = (id, initiative) => Object.assign(Object.create(WildPathCombatant.prototype), {id, initiative});
  const options = {};
  await fighter("ada", null)._preUpdate({initiative: 15}, options);
  await fighter("bo", null)._preUpdate({initiative: 9}, options);
  assert.deepEqual(options.wildpath.initiativeRolled, {ada: true, bo: true}, "one batch, each Combatant by id");
  const edited = {};
  await fighter("ada", 15)._preUpdate({initiative: 17}, edited);
  await fighter("bo", null)._preUpdate({hidden: true}, edited);
  assert.deepEqual(edited, {}, "a GM's edit or Portent's replacement, and an update without initiative, are no roll");
});

test("Initiative with physical dice: the roller types the d20 and its modifier is added; a closed prompt stops the rest", async () => {
  const {asked, posted, created} = table({policy: "physical", typed: [{natural: 12}, {ok: false, status: "cancelled"}]});
  const fighter = (id, name, agility) => Object.assign(Object.create(WildPathCombatant.prototype), {id, name, isOwner: true, hidden: false,
    token: null, updated: [], async update(data) { this.updated.push(data); return this; },
    actor: {system: {abilities: {agility: {value: agility}}}, getRollModes: () => [], getStatistic: () => ({totalModifier: 0})}});
  const ada = fighter("ada", "Ada", 16);
  const bo = fighter("bo", "Bo", 10);
  const written = [];
  const combat = Object.assign(Object.create(WildPathCombat.prototype), {turn: 0, combatants: new Map([["ada", ada], ["bo", bo]]),
    async updateEmbeddedDocuments(...args) { written.push(args); }});
  await combat.rollInitiative(["ada", "bo"]);
  assert.deepEqual(asked.map(request => [request.type, request.formula]), [["initiative", "1d20 + 3"], ["initiative", "1d20"]]);
  assert.deepEqual(written, [["Combatant", [{_id: "ada", initiative: 15}], {turnEvents: false, wildpath: {initiativeNaturals: {ada: 12}}}]], "the event is told the d20; Bo's closed prompt rolls nothing");
  assert.deepEqual([posted[0].formula, posted[0].total], ["1d20 + 3", 15], "the typed roll's card shows its entered d20 and modifier");
  assert.deepEqual(created[0].data.map(message => message.flags), [{core: {initiativeRoll: true}}], "a Portent may replace its d20");

  // Digital dice roll it; a closed prompt on one Combatant's own roll leaves its initiative.
  table({policy: "digital"});
  assert.equal(await bo.rollInitiative(), bo);
  assert.deepEqual(bo.updated, [{initiative: 20}]);
  table({policy: "physical", typed: [{ok: false, status: "cancelled"}]});
  await ada.rollInitiative();
  assert.deepEqual(ada.updated, []);
});

// Identical monsters (Q163 (a)): two Goblins of one Actor, one from a second drop of the same compendium creature, others.
function goblins({policy="digital", typed=[], shared=true, roster}) {
  const world = table({policy, typed});
  const {get} = world.game.settings;
  world.game.settings.get = (scope, key) => (key === "sharedInitiative") ? shared : get(scope, key);
  const {format} = world.game.i18n;
  world.game.i18n.format = (key, data) => (key === "WILDPATH.COMBAT.InitiativeGroup") ? `${data.names} (${data.count})` : format(key, data);
  const combatants = new Map(roster.map(({id, base="Actor.a", source="Compendium.goblin", kind="Goblin", type="npc", player=false, modes=[],
    summon=null, ...rest}) => {
    const actor = {type, system: {abilities: {agility: {value: 14}}}, getRollModes: () => modes, getStatistic: () => ({totalModifier: 0})};
    return [id, Object.assign(Object.create(WildPathCombatant.prototype), {id, name: id, isOwner: true, hidden: false, initiative: null, actor,
      isNPC: !player, token: {id: `t-${id}`, baseActor: {uuid: base, name: kind, _stats: {compendiumSource: source}},
        flags: summon ? {wildpath: {summon: {at: summon}}} : {}}}, rest)];
  }));
  const combat = Object.assign(Object.create(WildPathCombat.prototype), {turn: 0, combatants,
    async updateEmbeddedDocuments(_type, updates) { for ( const {_id, initiative} of updates ) combatants.get(_id).initiative = initiative; }});
  return {...world, combat, order: () => Object.fromEntries([...combatants].map(([id, {initiative}]) => [id, initiative]))};
}

test("Identical monsters share one initiative roll, prompt and card; others roll their own", async () => {
  const roster = [{id: "g1", hidden: true}, {id: "g2"}, {id: "g3", base: "Actor.b"},
    {id: "boss", base: "Actor.c", kind: "Goblin Boss"}, {id: "pet", player: true}, {id: "hero", type: "character"},
    {id: "poisoned", modes: [{mode: "disadvantage"}]}, {id: "wolf1", summon: 1}, {id: "wolf2", summon: 1}, {id: "other", summon: 2}];
  const typed = [11, 2, 3, 4, 5, 6, 7].map(natural => ({natural}));
  const {combat, order, asked, titles, created} = goblins({policy: "physical", typed, roster});
  await combat.rollInitiative(roster.map(({id}) => id));
  assert.deepEqual(order(), {g1: 13, g2: 13, g3: 13, boss: 4, pet: 5, hero: 6, poisoned: order().poisoned, wolf1: 8, wolf2: 8, other: 9});
  assert.equal(asked.length, 7);
  assert.match(titles[0], /g2, g3 \(2\)/, "the hidden one is not named");
  const [card] = created[0].data;
  assert.equal(card.speaker.token, "t-g2", "a visible one speaks for them");
  assert.deepEqual(card.flags.wildpath.initiativeGroup, ["g1", "g2", "g3"]);

  const off = goblins({shared: false, policy: "physical", typed, roster: roster.slice(0, 3)});
  await off.combat.rollInitiative(["g1", "g2", "g3"]);
  assert.deepEqual(off.order(), {g1: 13, g2: 4, g3: 5}, "the setting off: each its own");
});

test("Who is Surprised is settled before a roll looks at its creature", async () => {
  const {combat, game, asked} = goblins({roster: [{id: "g1"}, {id: "g2"}]});
  const waited = [];
  game.wildpath.fights = {beforeInitiative: async fight => {
    waited.push(fight);
    combat.combatants.get("g1").actor.getRollModes = () => [{mode: "disadvantage"}];
  }};
  await combat.rollInitiative(["g1", "g2"]);
  assert.deepEqual([waited, asked.map(({rollMode}) => rollMode)], [[combat], ["disadvantage", "normal"]], "one Surprised rolls apart from its kind");
  await combat.rollInitiative([]);
  const alone = Object.assign(combat.combatants.get("g2"), {parent: combat, update: async () => {}});
  await alone.rollInitiative();
  assert.equal(waited.length, 2, "not for nobody, and for one Combatant rolled by itself");
});

test("Shared initiative: one roll, a late joiner, a reroll, a number set by hand and a closed prompt", async () => {
  const physical = (typed, roster) => goblins({policy: "physical", typed: typed.map(natural => natural ? {natural} : {ok: false, status: "cancelled"}), roster});
  const one = physical([10], [{id: "g1"}, {id: "g2"}]);
  await one.combat.rollInitiative("g1");
  assert.deepEqual(one.order(), {g1: 12, g2: 12}, "one click rolls the kind");

  const late = physical([], [{id: "g1", initiative: 3}, {id: "g2", initiative: 12}, {id: "g3", initiative: 12}, {id: "g4"}]);
  await late.combat.rollInitiative(["g4"]);
  assert.deepEqual([late.order().g4, late.asked.length, late.created.length], [12, 0, 0], "what most of them have, with no roll or card");

  const again = physical([18], [{id: "g1", initiative: 3}, {id: "g2", initiative: 12}, {id: "g3", initiative: 12}]);
  await again.combat.rollInitiative(["g3"]);
  assert.deepEqual(again.order(), {g1: 3, g2: 20, g3: 20}, "the one changed by hand stays");

  const closed = physical([null], [{id: "g1"}, {id: "g2"}]);
  await closed.combat.rollInitiative(["g1", "g2"]);
  assert.deepEqual([closed.order(), closed.asked.length], [{g1: null, g2: null}, 1], "closed once, not asked again");

  const formula = goblins({roster: [{id: "g1", initiative: 12}, {id: "g2"}]});
  await formula.combat.rollInitiative(["g2"], {formula: "7"});
  assert.deepEqual(formula.order(), {g1: 12, g2: 7}, "a macro's own formula rolls");
});

test("Ability-score rolls with physical dice: a closed prompt keeps the scores rolled, and the next click rolls only the rest", async () => {
  const {asked} = table({policy: "physical",
    typed: [{total: 15}, {total: 14}, {ok: false, status: "cancelled"}, {total: 13}, {total: 12}, {total: 10}, {total: 9}]});
  globalThis.CONFIG = {WILDPATH: {ABILITIES: Object.fromEntries(["a", "b", "c", "d", "e", "f"].map(key => [key, {label: key}]))}};
  // The dialog's form, only as far as the dialog reads it.
  const elements = new Map();
  const form = {addEventListener() {}, querySelector(selector) {
    if ( !elements.has(selector) ) elements.set(selector, {value: "", hidden: false, disabled: false, innerHTML: "", textContent: "", focus() {},
      listeners: {}, addEventListener(type, listener) { this.listeners[type] = listener; }});
    return elements.get(selector);
  }};
  form.querySelector('select[name="method"]').value = "roll";
  const clicks = [];
  globalThis.foundry.applications = {api: {DialogV2: {wait: async config => {
    config.render(null, {element: {querySelector: () => form}});
    const button = form.querySelector("[data-roll]");
    for ( let click = 0; click < 2; click++ ) {
      await button.listeners.click();
      clicks.push([asked.length, button.disabled, form.querySelector("[data-hint]").textContent]);
    }
    return null;
  }}}};
  try {
    assert.equal(await chooseAbilityScores({name: "Ana", update: async () => {}}), false);
  } finally {
    delete globalThis.foundry.applications;
  }
  assert.deepEqual(clicks, [[3, false, 'WILDPATH.ABILITYSCORES.Rolled:{"values":"15, 14"}'],
    [7, true, 'WILDPATH.ABILITYSCORES.Rolled:{"values":"15, 14, 13, 12, 10, 9"}']]);
});
