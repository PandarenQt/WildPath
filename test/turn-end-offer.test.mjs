import {test} from "node:test";
import assert from "node:assert/strict";

// Foundry's Combat#nextTurn, recorded: WildPath's override runs the turn-end offers before it.
class FakeFoundryCombat {
  advanced = 0;
  begun = 0;
  // Foundry V14's own.
  _sortCombatants(a, b) {
    const [ia, ib] = [a, b].map(({initiative}) => initiative ?? -Infinity);
    return (ib - ia) || (a.id > b.id ? 1 : -1);
  }
  async startCombat() { this.begun += 1; return this; }
  async _manageTurnEvents() { return this.work?.(); }
  async nextRound() {
    this.advanced += 1;
    this.round += 1;
    this.turn = 0;
    return this;
  }
  async nextTurn() {
    this.advanced += 1;
    this.turn += 1;
    return this;
  }
}
const asked = [];
let answer = true;
globalThis.foundry = {documents: {Combat: FakeFoundryCombat}, applications: {api: {DialogV2: {confirm: async options => {
  asked.push(options.content);
  return typeof answer === "function" ? answer() : answer;
}}}}, utils: {escapeHTML: text => text.replaceAll("<", "&lt;")}};
globalThis.game = {users: {activeGM: {isSelf: true}}, i18n: {localize: key => key, format: (key, data) => `${key} ${data.name} ${data.creature}`}};
const notices = [];
globalThis.ui = {notifications: {info: message => notices.push(message)}};

const {default: WildPathCombat} = await import("../module/documents/combat.mjs");
const {resolveActorResourcePayment} = await import("../module/resolvers/resource-resolver.mjs");

/**
 * A sidekick with a Bonus Action Assist offered as its turn ends, beside an unflagged Bonus Action. Its use only declares
 * the Action, as Item#use does: the Bonus Action is spent later, by the authority.
 */
function sidekick({bonus=1, isOwner=true, offered=true, active=true, policy}={}) {
  const used = [];
  const action = (id, flags) => ({id, type: "action", name: id, flags: {wildpath: flags}, system: {active,
    getActivationCost: () => ({allOf: [{capability: "bonus-action", amount: 1}]})},
  use: async () => { used.push(id); return true; }});
  const actor = {name: "Aide", isOwner, effects: [], used,
    // As Actor#canUseAction plans it.
    canUseAction: (item, {policies}={}) => resolveActorResourcePayment({actorSystem: actor.system, cost: item.system.getActivationCost(),
      action: {tags: []}, policies}).ok,
    items: [action("Jab", {}), action("Ready Hand (Assist)", offered ? {turnEndOffer: true, reactionPolicy: policy} : {})],
    system: {resources: {action: {value: 1, max: 1}, bonus: {value: bonus, max: 1}, reaction: {value: 1, max: 1},
      movement: {value: 30, max: 30}}, pools: []}};
  return actor;
}
function combatOf(actor, {started=true}={}) {
  const combat = new WildPathCombat();
  Object.assign(combat, {round: 1, turn: 0, started, combatant: {actor}});
  return combat;
}

test("a controlled mount stands just before its rider, those tied with the rider keeping their place against both", () => {
  const order = (...entries) => {
    const combatants = new Map();
    for ( const [id, initiative, before] of entries ) combatants.set(id, {id, initiative, flags: before ? {wildpath: {before}} : {}, parent: {combatants}});
    const {_sortCombatants} = new WildPathCombat();
    const sorted = [...combatants.values()].sort(_sortCombatants).map(({id}) => id);
    assert.deepEqual([...combatants.values()].reverse().sort(_sortCombatants).map(({id}) => id), sorted, "whatever order they come in");
    return sorted.join(" ");
  };
  const tied = [["b-first", 14], ["m-rider", 14], ["z-last", 14], ["a-low", 9]];
  assert.equal(order(...tied, ["horse", 14.0005, "m-rider"]), "b-first horse m-rider z-last a-low");
  assert.equal(order(...tied, ["horse", 14.0005, "m-rider"], ["ghost", 14.0005, "gone"]), "ghost b-first horse m-rider z-last a-low", "its rider left the fight");
  assert.equal(order(...tied, ["horse", 20, "m-rider"]), "horse b-first m-rider z-last a-low", "an initiative of its own since");
  assert.equal(order(...tied, ["horse", null, "m-rider"]), "b-first m-rider z-last a-low horse");
  // Two riders tied, each on a mount, and one's earlier mount.
  assert.equal(order(...tied, ["horse", 14.0005, "m-rider"], ["wolf", 14.0005, "b-first"], ["bear", 14.0005, "m-rider"]),
    "wolf b-first bear horse m-rider z-last a-low");
});

test("a turn-end offer: the owner ending the turn is asked, a yes uses the Action and holds the turn until it is ended again", async () => {
  asked.length = 0;
  notices.length = 0;
  answer = true;
  const actor = {...sidekick(), name: "Bob <the Bold>"};
  const combat = combatOf(actor);
  await combat.nextTurn();
  assert.deepEqual([asked, actor.used, combat.advanced, notices],
    [["<p>WILDPATH.COMBAT.TurnEndOffer Ready Hand (Assist) Bob &lt;the Bold></p>"], ["Ready Hand (Assist)"], 0,
      ["WILDPATH.COMBAT.TurnEndOfferUsed Ready Hand (Assist) Bob &lt;the Bold>"]],
    "only the flagged Action; its targets and cost come after use returns; Foundry shows a notice as HTML too");
  // Resolved meanwhile, its Bonus Action spent: ending the turn again advances it without asking.
  actor.system.resources.bonus.value = 0;
  await combat.nextTurn();
  assert.deepEqual([asked.length, actor.used.length, combat.advanced], [1, 1, 1]);
  // Refused or cancelled meanwhile, its Bonus Action unspent: offered again.
  const again = sidekick();
  const second = combatOf(again);
  await second.nextTurn();
  answer = false;
  await second.nextTurn();
  assert.deepEqual([again.used.length, second.advanced], [1, 1]);
});

test("a turn-end offer follows its Always / Ask / Never setting, and a use refused before it is declared advances the turn", async () => {
  asked.length = 0;
  answer = true;
  const never = sidekick({policy: "never"});
  const skipped = combatOf(never);
  await skipped.nextTurn();
  assert.deepEqual([asked.length, never.used, skipped.advanced], [0, [], 1], "Never: not offered");
  const always = sidekick({policy: "always"});
  const automatic = combatOf(always);
  await automatic.nextTurn();
  assert.deepEqual([asked.length, always.used, automatic.advanced], [0, ["Ready Hand (Assist)"], 0], "Always: used without asking");
  const refused = sidekick();
  refused.items[1].use = async () => false;
  const declined = combatOf(refused);
  await declined.nextTurn();
  assert.deepEqual([asked.length, declined.advanced], [1, 1], "Item#use refused it (a choice cancelled): the turn advances");
});

test("a turn-end offer is not asked when its cost is spent, its Action inactive, the user not its owner, or outside a started combat", async () => {
  answer = true;
  // A spent Bonus Action: not offered, though the unspent Action could stand in for it (the project's rule).
  for ( const [actor, options] of [[sidekick({bonus: 0}), {}],[sidekick({active: false}), {}], [sidekick({isOwner: false}), {}],
    [sidekick({offered: false}), {}], [sidekick(), {started: false}]] ) {
    asked.length = 0;
    const combat = combatOf(actor, options);
    await combat.nextTurn();
    assert.deepEqual([asked.length, actor.used, combat.advanced], [0, [], 1], "nothing asked, the turn still advances");
  }
});

test("a declined or failed turn-end offer still advances once; a second click while asking does not advance twice", async () => {
  asked.length = 0;
  answer = false;
  const declined = combatOf(sidekick());
  await declined.nextTurn();
  assert.deepEqual([asked.length, declined.advanced], [1, 1]);
  // Failed: the turn advances all the same.
  const broken = sidekick();
  broken.items[1].use = async () => { throw new Error("no target"); };
  answer = true;
  const failing = combatOf(broken);
  const warn = console.warn;
  console.warn = () => {};
  try { await failing.nextTurn(); } finally { console.warn = warn; }
  assert.equal(failing.advanced, 1);
  // Two clicks while the first one's question is open: one advance.
  let release;
  answer = () => new Promise(resolve => { release = resolve; });
  const combat = combatOf(sidekick());
  const first = combat.nextTurn();
  await new Promise(resolve => setImmediate(resolve));
  await combat.nextTurn();
  release(false);
  await first;
  assert.equal(combat.advanced, 1);
  // Advanced meanwhile (another GM): not advanced again.
  answer = () => { moved.turn += 1; return false; };
  const moved = combatOf(sidekick());
  await moved.nextTurn();
  assert.deepEqual([moved.advanced, moved.turn], [0, 1]);
  // By its Combatant: a mount joining ahead meanwhile leaves it the same turn, another creature in its place does not.
  for ( const [change, advanced] of [[{turn: 1}, 1], [{combatant: {id: "foe"}}, 0]] ) {
    const fight = combatOf(sidekick());
    fight.combatant.id = "aide";
    answer = () => { Object.assign(fight, change); return false; };
    await fight.nextTurn();
    assert.equal(fight.advanced, advanced);
  }
});

test("Next pressed while the last turn change still runs waits for it, and passes one turn", async () => {
  for ( const advance of ["nextTurn", "nextRound"] ) {
    const combat = combatOf(null);
    let finish;
    combat.work = () => new Promise(resolve => { finish = resolve; });
    void combat._manageTurnEvents();
    const presses = [combat[advance](), combat[advance]()];
    await new Promise(setImmediate);
    assert.equal(combat.advanced, 0, "the creature in between has not had its turn start");
    finish();
    await Promise.all(presses);
    assert.equal(combat.advanced, 1, "the second press while waiting is not another turn");
    await combat[advance]();
    assert.equal(combat.advanced, 2, "nothing left to wait for");
  }
  // Stepped back meanwhile, the press is no longer for this turn; failed turn work holds nothing up.
  const combat = combatOf(null);
  let fail;
  combat.work = () => new Promise((_resolve, reject) => { fail = reject; });
  combat._manageTurnEvents().catch(() => {});
  const press = combat.nextTurn();
  combat.turn = -1;
  fail(new Error("turn work"));
  await press;
  assert.equal(combat.advanced, 0);
  await combat.nextTurn();
  assert.equal(combat.advanced, 1);
});

test("Start with initiative missing asks: roll and start, start anyway, or cancel; a roll left open does not start", async () => {
  const {DialogV2} = foundry.applications.api;
  const fight = initiatives => {
    const combat = new WildPathCombat();
    const combatants = initiatives.map((initiative, index) => ({id: `c${index}`, name: `C${index}`, initiative}));
    return Object.assign(combat, {round: 0, started: false, combatants, rolled: [], rollInitiative: async function(ids) {
      this.rolled.push(...ids);
      for ( const combatant of combatants ) if ( ids.includes(combatant.id) && !this.closed ) combatant.initiative = 10;
    }});
  };
  const said = [];
  let choice = null;
  DialogV2.wait = async options => { said.push(options.content); return choice; };
  foundry.utils = {escapeHTML: text => text};
  const {format} = game.i18n;
  game.i18n.format = (key, {names}) => `${key} ${names}`;
  try {
    const run = async (answered, initiatives, extra={}, options=undefined) => {
      choice = answered;
      const combat = Object.assign(fight(initiatives), extra);
      await combat.startCombat(options);
      return [combat.begun, combat.rolled];
    };
    assert.deepEqual(await run("roll", [11, null, null]), [1, ["c1", "c2"]]);
    assert.deepEqual(said, ["<p>WILDPATH.COMBAT.InitiativeMissing C1, C2</p>"]);
    assert.deepEqual(await run("roll", [11, null], {closed: true}), [0, ["c1"]]);
    assert.deepEqual(await run("start", [11, null]), [1, []]);
    assert.deepEqual(await run("cancel", [11, null]), [0, []]);
    assert.deepEqual(await run(null, [11, null]), [0, []]);
    said.length = 0;
    assert.deepEqual(await run("cancel", [11, 0]), [1, []], "all rolled: not asked");
    assert.deepEqual(await run("cancel", [11, null], {}, {askInitiative: false}), [1, []]);
    assert.deepEqual(said, []);
  } finally {
    delete DialogV2.wait;
    delete foundry.utils;
    game.i18n.format = format;
  }
});

test("a player's Next waits for the active GM's turn work, and is held while the GM has not answered", async () => {
  const game = globalThis.game;
  const ui = globalThis.ui;
  const theirs = combatOf(null);
  let finish;
  theirs.work = () => new Promise(resolve => { finish = resolve; });
  const queries = (globalThis.CONFIG = {queries: {}}).queries;
  WildPathCombat.registerTurnWorkQuery();
  const gm = {isSelf: false, active: true, query: (name, data) => queries[name](data)};
  globalThis.game = {...game, users: {activeGM: gm}, user: {hasPermission: () => true}, combats: new Map([["fight", theirs]])};
  try {
    void theirs._manageTurnEvents();
    const mine = Object.assign(combatOf(null), {id: "fight"});
    const press = mine.nextTurn();
    await new Promise(setImmediate);
    assert.equal(mine.advanced, 0);
    finish();
    await press;
    assert.equal(mine.advanced, 1);
    const told = [];
    globalThis.ui = {notifications: {warn: message => told.push(message)}};
    gm.query = async () => { throw new Error("operation has timed out"); };
    await mine.nextTurn();
    assert.equal(mine.advanced, 1, "still running there: pressed again, it waits again");
    assert.deepEqual(told, ["WILDPATH.COMBAT.TurnWorkHeld"], "and its user is told");
    // The GM leaves meanwhile, and none is there: the next creature's turn start would run nowhere.
    gm.query = async () => { game.users = globalThis.game.users; globalThis.game.users = {activeGM: null}; throw new Error("timed out"); };
    await mine.nextTurn();
    await mine.nextTurn();
    await mine.nextRound();
    assert.deepEqual([mine.advanced, told.slice(1)], [1, Array(3).fill("WILDPATH.COMBAT.TurnNeedsGM")]);
    mine.started = false;
    await mine.nextTurn();
    assert.equal(mine.advanced, 2, "a combat not started has no turns to run");
  } finally {
    globalThis.game = game;
    delete globalThis.CONFIG;
    globalThis.ui = ui;
  }
});
