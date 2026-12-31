import {test} from "node:test";
import assert from "node:assert/strict";
import {diceTerms, rollFromTerms} from "./fixtures/foundry-dice-terms.mjs";

// Only the globals needed to import the real Actor class; no Foundry schema emulation.
globalThis.Actor = class {};
globalThis.foundry = {
  data: {fields: {}, ActiveEffectTypeDataModel: class {}},
  utils: {isEmpty: value => Object.keys(value).length === 0, randomID: () => "abc", escapeHTML: String},
  dice: {terms: diceTerms}
};
Math.clamp = (value, min, max) => Math.min(Math.max(value, min), max);
const {default: WildPathActor} = await import("../module/documents/actor.mjs");
const {WILDPATH} = await import("../module/config.mjs");
const {answerRollLocally} = await import("../module/resolvers/multiplayer-action-coordinator.mjs");
const {createPhysicalDiceProvider} = await import("../module/resolvers/roll-provider-resolver.mjs");
const {createFoundryDigitalRollProvider} = await import("../module/adapters/foundry-digital-roll-provider.mjs");
const {createTestPromptAdapter} = await import("../module/adapters/test-prompt-adapter.mjs");
const {countedRollTotal} = await import("../module/helpers/rolls.mjs");

// A sheet roll answered as an Action's: the Foundry digital provider (its d20 shows 20) or the physical one, asking the prompt.
function sheetGame({policy, typed=[]}) {
  const asked = [];
  const posted = [];
  const notified = [];
  const prompt = createTestPromptAdapter({queue: typed});
  globalThis.CONFIG = {WILDPATH};
  globalThis.ChatMessage = {getSpeaker: () => ({})};
  globalThis.Roll = class Roll {
    static fromData(data) { return Object.assign(new Roll(data.formula), data); }
    static fromTerms(terms) { return rollFromTerms(Roll, terms); }
    constructor(formula) { this.formula = formula; }
    async evaluate() {
      const typed = Number(this.formula);
      this.dice = Number.isFinite(typed) ? [] : [{faces: 20, number: 1, results: [{result: 20, active: true}]}];
      this.total = Number.isFinite(typed) ? typed : 20 + 3;
      this.evaluated = true;
      return this;
    }
    toJSON() { return {formula: this.formula, total: this.total, evaluated: true, dice: this.dice}; }
    async toMessage(data) { posted.push({formula: this.formula, total: this.total, dice: this.dice, ...data}); return {id: `card-${posted.length}`}; }
  };
  const providers = [createFoundryDigitalRollProvider(), createPhysicalDiceProvider()];
  globalThis.game = {i18n: {localize: key => key, format: key => key}, wildpath: {requestRoll: (rollRequest, {title}={}) => {
    asked.push(rollRequest);
    return answerRollLocally({rollRequest, title, promptPorts: [prompt], rollProviders: providers,
      context: {providerId: policy === "physical" ? "physical-dice" : "foundry-digital"}, notify: event => notified.push(event)});
  }}};
  return {asked, posted, notified};
}

function hero(statistic={}) {
  const actor = Object.assign(Object.create(WildPathActor.prototype), {uuid: "Actor.hero", name: "Ana", effects: [], items: [],
    statuses: new Set(), flags: {}, system: {abilities: {fortitude: {value: 16}}}});
  actor.allApplicableEffects = () => [];
  actor.getRollModes = () => [];
  return Object.assign(actor, statistic);
}

test("a sheet roll with physical dice gives the typed natural d20 in a RollResult, as digital dice do", async () => {
  const physical = sheetGame({policy: "physical", typed: [{natural: 1}]});
  const result = await hero().rollTest({save: "fortitude"});
  assert.equal(result.natural, 1, "the natural 1 is kept, not lost in a typed total");
  assert.equal(result.total, 1 + 3, "the d20 plus the Fortitude save modifier");
  assert.equal(result.provenance.type, "physical");
  assert.equal(physical.asked[0].type, "saving-throw");
  assert.deepEqual([physical.posted[0].formula, physical.posted[0].total, physical.posted[0].dice?.[0]?.results],
    ["1d20 + 3", 4, [{result: 1, active: true}]], "the typed roll's card shows its entered d20 and its modifier");
  assert.equal(physical.posted[0].flags.wildpath.rollTest.save, "fortitude");

  const {posted} = sheetGame({policy: "digital"});
  const digital = await hero().rollTest({save: "fortitude"});
  assert.deepEqual([digital.natural, digital.total, digital.provenance.type], [20, 23, "foundry-digital"],
    "the digital provider gives the same RollResult shape");
  assert.deepEqual([posted[0].formula, posted[0].total], ["1d20 + 3", 23], "its card shows the dice as rolled");
});

test("a player's creature's sheet roll has its details on its card; another's only on one the GMs alone read", async () => {
  const roll = async (owned, messageMode) => {
    const {posted} = sheetGame({policy: "digital"});
    game.settings = {get: (_scope, key) => (key === "messageMode" ? messageMode : undefined)};
    await hero({hasPlayerOwner: owned}).rollTest({save: "fortitude"});
    return posted[0].flags.wildpath.rollDetails ?? null;
  };
  const own = await roll(true, "public");
  assert.deepEqual([own.d20.natural, own.parts, own.total], [20, [{name: WILDPATH.ABILITIES.fortitude.label, value: "+3"}], 23]);
  assert.deepEqual(await roll(false, "public"), {natural: 20}, "only what its dice show anyway");
  assert.equal((await roll(false, "gm")).total, 23);
});

test("a sheet reroll shows the total it took the place of, and what caused it", async () => {
  const {posted} = sheetGame({policy: "physical", typed: [{natural: 1}, {natural: 9}]});
  await hero().rollTest({save: "fortitude", rerolled: true, replaces: 6});
  await hero().rollTest({save: "fortitude", rerolled: true, rerolledWith: "Indomitable", replaces: 4});
  assert.deepEqual(posted.map(card => card.flags.wildpath.rollDetails), [{natural: 1, was: {total: 6, by: "WILDPATH.INSPIRATION.Title"}},
    {was: {total: 4, by: "Indomitable"}}], "a typed natural 1 too");
});

test("a sheet roll asks what may change its Advantage before its d20, but not a reroll or a roll its caller judges", async () => {
  const table = sheetGame({policy: "digital"});
  const asked = [];
  globalThis.game.wildpath.offerRollMode = async roll => { asked.push(roll); return {mode: "normal", changed: [{mode: "normal", name: "Calm"}]}; };
  const token = {uuid: "Scene.s.Token.t"};
  const ana = hero({getRollModes: () => [{mode: "advantage"}]});
  await ana.rollTest({save: "fortitude", token});
  assert.deepEqual(asked, [{token, ability: "fortitude", skill: null, save: "fortitude", modes: ["advantage"], asked: false}]);
  assert.equal(table.asked[0].rollMode, "normal");
  assert.match(table.asked[0].formula, /^1d20/);
  assert.deepEqual(table.asked[0].metadata.breakdown.changed, [{mode: "normal", name: "Calm"}]);
  await ana.rollTest({save: "fortitude", token, search: true});
  assert.deepEqual(table.posted[1].flags.wildpath.rollTest.rollModes, [], "a search is judged by the changed roll");
  await ana.rollTest({save: "fortitude", token, rerolled: true});
  await ana.rollTest({save: "fortitude", token, judged: true});
  assert.equal(asked.length, 2);
  assert.deepEqual(table.asked.slice(2).map(request => request.rollMode), ["advantage", "advantage"]);
});

test("a sheet roll given a Token speaks as it, not a linked Token on the viewed Scene", async () => {
  const {posted} = sheetGame({policy: "digital"});
  globalThis.ChatMessage = {getSpeaker: ({token}) => ({token: token?.id ?? null})};
  const ana = hero();
  ana.getActiveTokens = () => [{document: {id: "viewed-scene-token"}}];
  await ana.rollTest({ability: "fortitude", token: {id: "acting-token"}});
  await ana.rollTest({ability: "fortitude"});
  assert.deepEqual(posted.map(card => card.speaker.token), ["acting-token", "viewed-scene-token"],
    "the given Token speaks; with none, its first active Token as before");
});

test("a sheet roll of a Token the GM hid is not named on a card others read, and is on the GMs' own", async () => {
  const {posted} = sheetGame({policy: "digital"});
  let mode = "public";
  globalThis.game.settings = {get: (_scope, key) => ((key === "messageMode") ? mode : null)};
  globalThis.ChatMessage = {getSpeaker: () => ({alias: "Ogre"})};
  const token = {id: "ambusher", hidden: true};
  await hero().rollTest({save: "fortitude", token});
  mode = "gm";
  await hero().rollTest({save: "fortitude", token});
  assert.deepEqual(posted.map(card => card.speaker.alias), ["WILDPATH.REACTIONS.Event.Someone", "Ogre"]);
});

test("a typed d20 under a floor (Reliable Talent) shows as a digital one does, so a Portent replaces it to the same total", async () => {
  const {createD20RollRequest} = await import("../module/helpers/rolls.mjs");
  const {requestShownRoll} = await import("../module/adapters/foundry-digital-roll-provider.mjs");
  const {replacedTotal} = await import("../module/adapters/foundry-v14-portent.mjs");
  sheetGame({policy: "physical", typed: [{natural: 3}]});
  const request = createD20RollRequest({id: "sheet:floor", resolutionId: "sheet", type: "skill-check", modifier: 5,
    expected: {naturalMinimum: 10}});
  const {result, roll} = await requestShownRoll(request);
  assert.equal(result.total, 15, "the 3 counts as 10, plus 5");
  assert.deepEqual([roll.formula, roll.total, roll.dice[0].results], ["1d20min10 + 5", 15,
    [{result: 3, active: true, count: 10, rerolled: true}]], "the die as rolled, counted as its floor, as Foundry's min leaves it");
  assert.equal(replacedTotal(roll, 2), 2 + 5, "the Portent die in the counted 10's place, as on a digital 1d20min10 + 5");
});

test("a sheet roll's floor (Indomitable Might) is on its RollResult; closing the prompt rolls nothing", async () => {
  const {posted} = sheetGame({policy: "physical", typed: [{natural: 2}]});
  const floored = await hero({getRollOutcomes: () => [{outcome: "minimum-score"}]}).rollTest({save: "fortitude"});
  assert.deepEqual([floored.total, floored.totalMinimum, countedRollTotal(floored)], [5, 16, 16],
    "rolled 2 + 3, counted as its Fortitude score");
  assert.equal(posted[0].flags.wildpath.rollTest.totalMinimum, 16, "its card keeps the floor for a later Portent");

  // A roll is a required request: its closed prompt comes back as REQUIRED_REQUEST_CANCELLED, which is no failure either.
  const closed = sheetGame({policy: "physical", typed: [{ok: false, status: "cancelled"}]});
  assert.equal(await hero().rollTest({ability: "fortitude"}), null, "closed unrolled");
  assert.deepEqual(closed.notified, [], "closing the prompt warns no one");
});

test("answerRollLocally asks again after a rejected physical roll, and counts a floored total", async () => {
  const {createD20RollRequest} = await import("../module/helpers/rolls.mjs");
  const rollRequest = createD20RollRequest({id: "sheet:roll", resolutionId: "sheet", type: "ability-check", modifier: 2,
    expected: {totalMinimum: 18}});
  const notified = [];
  const result = await answerRollLocally({rollRequest, promptPorts: [createTestPromptAdapter({queue: [{natural: 25}, {natural: 9}]})],
    rollProviders: [createPhysicalDiceProvider()], context: {providerId: "physical-dice"}, notify: event => notified.push(event)});
  assert.equal(result.natural, 9, "the second, valid die");
  assert.deepEqual(notified.map(event => event.error.code), ["INVALID_MANUAL_RESULT"], "the roller is told why");
  assert.deepEqual([result.total, countedRollTotal(result)], [11, 18], "the total as rolled, counted as its floor");
  assert.equal(countedRollTotal(null), null);

  // The last rejected entry ends the roll, and says so.
  const told = [];
  const given = await answerRollLocally({rollRequest, promptPorts: [createTestPromptAdapter({queue: [{natural: 25}, {natural: 0}, {natural: 21}]})],
    rollProviders: [createPhysicalDiceProvider()], context: {providerId: "physical-dice"}, notify: event => told.push(event)});
  assert.equal(given, null, "three bad entries roll nothing");
  assert.deepEqual(told.map(event => event.error.code), ["INVALID_MANUAL_RESULT", "INVALID_MANUAL_RESULT", "ROLL_NOT_ENTERED"],
    "told to enter it again before the second and third tries, then that the roll is over");
});

test("a check rolled to search marks its card with each source's roll mode, for the GM to search from it, and returns its id", async () => {
  const {posted} = sheetGame({policy: "physical", typed: [{natural: 9}, {natural: 4}]});
  const ana = hero({getRollModes: () => [{mode: "advantage"}, {mode: "disadvantage"}, {mode: "advantage"}]});
  const result = await ana.rollTest({ability: "fortitude", search: true});
  assert.deepEqual([result.rollMode, result.messageId], ["advantage", "card-1"]);
  const {search, rollModes, naturalMinimum} = posted[0].flags.wildpath.rollTest;
  assert.deepEqual([search, rollModes, naturalMinimum], [true, ["advantage", "disadvantage", "advantage"], undefined]);
  await ana.rollTest({ability: "fortitude"});
  assert.deepEqual([posted[1].flags.wildpath.rollTest.search, posted[1].flags.wildpath.rollTest.rollModes], [undefined, undefined],
    "a check not rolled to search marks nothing");
});

test("a requested save its rules decide says so on its card; a roll nobody asked for does not", async () => {
  const {posted} = sheetGame({policy: "digital"});
  const held = outcomes => hero({getRollOutcomes: () => outcomes.map(outcome => ({outcome}))});
  await held(["automatic-failure"]).rollTest({save: "fortitude", request: "m0"});
  await held(["automatic-failure", "automatic-success"]).rollTest({save: "fortitude", request: "m0"});
  await held(["automatic-failure"]).rollTest({save: "fortitude"});
  assert.deepEqual(posted.map(card => card.flags.wildpath.rollTest.forced), ["automatic-failure", "automatic-success", undefined]);
});

test("an open sheet is drawn again as its effects' time moves on", async () => {
  const drawn = [];
  await hero({render: force => drawn.push(force)}).onUpdateEffectDurations([], "updateWorldTime");
  assert.deepEqual(drawn, [false]);
  const typing = {element: {querySelector: selector => (/prose-mirror/.test(selector) ? {} : null)}};
  await hero({apps: {sheet: typing}, render: force => drawn.push(force)}).onUpdateEffectDurations([], "updateWorldTime");
  assert.equal(drawn.length, 1, "not under someone typing in it");
});

test("a feature's reroll of a sheet roll (test-offer-card) adds its bonus and mode and names itself; rolled-in help is on the card", async () => {
  const {asked, posted} = sheetGame({policy: "physical", typed: [{natural: 11}]});
  await hero().rollTest({save: "fortitude", rerolled: true, rerolledWith: "Indomitable", bonus: 9});
  assert.deepEqual([asked[0].formula, posted[0].total, posted[0].flags.wildpath.rollTest.rerolled], ["1d20 + 12", 23, true]);
  assert.match(posted[0].flavor, /TESTOFFER\.RerolledWith/);
  // A reroll with its own mode (Countercharm's Advantage) asks for it. (The stub's digital d20 cannot roll two.)
  await hero().rollTest({save: "fortitude", rollMode: "advantage"});
  assert.equal(asked[1].rollMode, "advantage");
  const help = sheetGame({policy: "digital"});
  // Inspiring Help's Assist, used up by the check: its die is rolled in, and its card says so, so it is not offered again.
  const assist = {id: "assist", flags: {wildpath: {conditionEffect: {definition: {endsWhen: "checks"},
    metadata: {addDie: {tests: ["check"], faces: {type: "constant", value: 4}}}}}}, system: {ruleElements: [{data: {domains: ["check"]}}]}};
  await Object.assign(hero(), {effects: [assist]}).rollTest({ability: "fortitude"});
  assert.deepEqual([help.asked[0].formula.includes("1d4"), help.posted[0]?.flags.wildpath.rollTest.folded], [true, ["assist"]]);
  await hero().rollTest({ability: "fortitude"});
  assert.equal("folded" in help.posted.at(-1).flags.wildpath.rollTest, false);
  // Its ending written in a list (effectEndings) is used up the same.
  const listed = {...assist, id: "listed", flags: {wildpath: {conditionEffect: {...assist.flags.wildpath.conditionEffect,
    definition: {endsWhen: ["attacked", {when: "checks"}]}}}}};
  await Object.assign(hero(), {effects: [listed]}).rollTest({ability: "fortitude"});
  assert.deepEqual(help.posted.at(-1).flags.wildpath.rollTest.folded, ["listed"]);
});

test("a roll its caller judges at once (Dispel Magic's check, a scroll's) posts a card with nothing to change it afterwards", async () => {
  const {posted} = sheetGame({policy: "digital"});
  const result = await hero().rollTest({ability: "fortitude", judged: true});
  assert.ok(result, "still rolled and returned");
  // No rollTest flag: Heroic Inspiration, Portent and the test offers each read it before offering anything.
  assert.equal(posted[0].flags.wildpath?.rollTest, undefined);
});

test("a charmed creature gives its charmer alone Advantage on social checks about it", async () => {
  sheetGame({policy: "physical", typed: Array.from({length: 5}, () => ({natural: 9}))});
  const named = id => Object.assign(hero(), {id, uuid: `Actor.${id}`, system: {abilities: {presence: {value: 10}, wits: {value: 10}}}});
  const [bard, rogue, guard] = ["bard", "rogue", "guard"].map(named);
  delete guard.getRollModes;
  guard.auraOwners = () => [];
  guard.effects = [{id: "charm", uuid: "Actor.guard.ActiveEffect.charm", name: "Charmed", documentName: "ActiveEffect", type: "condition", disabled: false, statuses: new Set(["charmed"]),
    system: {type: "charmed", ruleElements: WILDPATH.CONDITIONS.charmed.ruleElements}, flags: {wildpath: {conditionEffect: {conditionId: "charmed", sourceRef: "actor:bard"}}}}];
  guard.allApplicableEffects = () => guard.effects;
  globalThis.fromUuidSync = uuid => ((uuid === "Actor.guard") ? guard : null);
  game.user = {targets: [{actor: guard}]};
  const mode = async (actor, skill) => (await actor.rollTest({skill})).rollMode;
  assert.deepEqual([await mode(bard, "persuasion"), await mode(bard, "intimidation"), await mode(bard, "insight"), await mode(rogue, "persuasion")],
    ["advantage", "advantage", "normal", "normal"]);
  game.user.targets = [];
  assert.equal(await mode(bard, "persuasion"), "normal", "nobody targeted");
  delete globalThis.fromUuidSync;
});

test("a check counts the `checked` modes of whoever its user targets, and its reroll those of the same creatures", async () => {
  const {posted} = sheetGame({policy: "physical", typed: [{natural: 9}, {natural: 9}, {natural: 9}, {natural: 9}, {natural: 9}]});
  const asked = [];
  const sphinx = {uuid: "Actor.sphinx", getRollModes: domains => { asked.push(domains); return domains.includes("checked.insight") ? [{mode: "disadvantage"}] : []; }};
  globalThis.fromUuidSync = uuid => ((uuid === "Actor.sphinx") ? sphinx : null);
  const ana = hero();
  ana.system.abilities.wits = {value: 10};
  game.user = {targets: [{actor: sphinx}, {actor: ana}]};
  assert.equal((await ana.rollTest({skill: "insight"})).rollMode, "disadvantage");
  assert.deepEqual(asked, [["checked", "checked.wits", "checked.insight"]]);
  assert.deepEqual(posted[0].flags.wildpath.rollTest.about, ["Actor.sphinx"], "its card keeps who it was about, never its roller");
  assert.equal((await ana.rollTest({skill: "perception"})).rollMode, "normal", "another skill");
  assert.equal((await ana.rollTest({skill: "insight", judged: true})).rollMode, "normal", "a roll judged at once is about nobody");
  game.user.targets = [];
  assert.equal((await ana.rollTest({skill: "insight", rerolled: true, about: ["Actor.sphinx"]})).rollMode, "disadvantage");
  game.user.targets = [{actor: sphinx}];
  assert.equal((await ana.rollTest({skill: "insight", rerolled: true, about: []})).rollMode, "normal", "a reroll is not about a later target");
  delete globalThis.fromUuidSync;
});
