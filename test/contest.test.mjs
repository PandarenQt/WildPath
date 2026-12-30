import test from "node:test";
import assert from "node:assert/strict";
import {WILDPATH} from "../module/config.mjs";
import {validateActionDefinition} from "../module/helpers/action-definitions.mjs";
import {evaluatePredicate} from "../module/helpers/predicates.mjs";
import {pushedTargets, rolledTargets} from "../module/helpers/forced-movement.mjs";
import {projectPendingRequestPayloadForChooser, sanitizeResolutionResultForTransport} from "../module/helpers/multiplayer-authority.mjs";
import {createPromptViewModel} from "../module/helpers/prompt-view-models.mjs";
import {foundryActionIntentToStagedOptions, foundryCanCommitLocallyForIntent, resolvedTests} from "../module/resolvers/foundry-multiplayer-runtime.mjs";
import {planStagedActionResolution} from "../module/resolvers/action-pipeline-resolver.mjs";
import {actionItem, actorSystem, fakeActor, fakeGame, fakeScene, fakeTokenDocument, completed, runtimeClients, runtimeStatistic, setGlobal, withConditions} from "./fixtures/action-runtime.mjs";
import {createTestPromptAdapter} from "../module/adapters/test-prompt-adapter.mjs";
import {createTestRollProvider} from "../module/resolvers/roll-provider-resolver.mjs";
import {FakeSquareGrid} from "./fixtures/foundry-grids.mjs";
import {answer, pendingIds} from "./fixtures/pending-answers.mjs";

/* A contest (`check.contest`): the Action's check against another creature's own rolled check. */

const definition = {schemaVersion: 1, id: "action:tug", label: "Tug", costs: {allOf: []}, range: {type: "reach", distance: {value: 5, unit: "ft"}},
  targeting: {type: "single", required: true, count: 1}, check: {skill: "athletics", contest: {skills: ["athletics", "acrobatics"], incapacitatedFails: true}},
  effects: [{id: "down", type: "condition", conditionId: "prone", checkOutcomePolicy: "success"}]};
const statistics = values => domain => ((domain in values) ? runtimeStatistic(domain, values[domain]) : null);

/** The Action declared by `source` (Athletics +5) on `target` (Athletics +1, Acrobatics +3), its answers given by suffix. */
async function contest(t, {action=definition, common=null, rules="2014", user="player-a", source=[], target=[], prepare=() => {}, players=["player-b"]}={}) {
  setGlobal(t, "CONFIG", {WILDPATH});
  const scene = fakeScene(new FakeSquareGrid(), {id: "scene-contest"});
  const make = (id, values, conditions, owners) => withConditions(fakeActor(id, {system: actorSystem(), statistics: statistics(values), owners}), ...conditions);
  const mover = make("mover", {"check.athletics": 5}, source, ["player-a"]);
  const holder = make("holder", {"check.athletics": 1, "check.acrobatics": 3}, target, players);
  const tokens = [[mover, {i: 0, j: 0}], [holder, {i: 1, j: 0}]].map(([actor, offset]) => fakeTokenDocument({id: `${actor.id}-token`, actor, scene, offset}));
  for ( const token of tokens ) Object.assign(token, {name: token.actor.id}).actor.tokens = [token];
  scene.tokens = tokens;
  scene.tokens.get = id => tokens.find(token => token.id === id);
  const game = fakeGame({actors: [mover, holder], scenes: [scene]});
  for ( const user of game.users.values() ) user.active = true;
  game.users.activeGM = game.users.get("gm-a");
  game.settings = {get: (_scope, key) => ((key === "rulesVersion") ? rules : null)};
  const [actor, aimed] = (user === "player-a") ? [mover, holder] : [holder, holder];
  prepare({mover, holder, game, scene});
  const intent = {actorRef: actor.uuid, actionRef: common ?? actionItem(action, mover).uuid,
    targetRefs: [{actorRef: aimed.uuid, tokenId: "holder-token", sceneId: scene.id}]};
  const resolved = await foundryActionIntentToStagedOptions({senderUserId: user, game, intent});
  assert.equal(resolved.ok, true, resolved.reason);
  const planned = planStagedActionResolution({...resolved.options, services: resolved.services});
  assert.equal(planned.ok, true, JSON.stringify(planned.state.errors));
  const reply = (state, suffix, value) => answer(state, suffix, (typeof value === "number") ? {natural: value} : value, {services: resolved.services});
  return {state: planned.state, reply, options: resolved.options, holder, mover, game, intent,
    play: (...answers) => answers.reduce((state, [suffix, value]) => reply(state, suffix, value), planned.state)};
}
const prone = state => (state.results.effectResolution?.applications ?? state.results.effectResolution?.applied ?? state.input.effects?.conditions ?? []).length;

test("each side is asked for its own roll, the opponent with the skill its controller picks; the higher total wins and a tie changes nothing", async t => {
  const {state, play} = await contest(t);
  assert.deepEqual(pendingIds(state), ["check-roll", "contest-skill"]);
  const [own, skill] = state.pendingRequests;
  assert.equal(own.authority.kind, "source-controller");
  assert.deepEqual([skill.authority, skill.payload.options.map(option => option.value), skill.payload.defaultValue],
    [{kind: "specific", userIds: ["player-b", "gm-a"]}, ["athletics", "acrobatics"], "acrobatics"]);

  const picked = play(["contest-skill", {choices: {skill: "acrobatics"}}], ["check-roll", 10]);
  assert.deepEqual(pendingIds(picked), ["contest-roll"]);
  const roll = picked.pendingRequests[0].payload.rollRequest;
  assert.deepEqual([roll.type, roll.modifiers[0].value, roll.metadata.skill, roll.source.tokenId, picked.pendingRequests[0].authority.userIds],
    ["skill-check", 3, "acrobatics", "holder-token", ["player-b", "gm-a"]]);

  const outcome = (mine, theirs, pick="acrobatics") => {
    const done = play(["contest-skill", pick], ["check-roll", mine], ["contest-roll", theirs]);
    const {success, contest: other} = done.results.checkResolution;
    return [success, other.total, other.skill, other.success, prone(done)];
  };
  assert.deepEqual(outcome(11, 12), [true, 15, "acrobatics", false, 1], "16 beats 15");
  assert.deepEqual(outcome(10, 12), [false, 15, "acrobatics", true, 0], "15 ties 15");
  assert.deepEqual(outcome(9, 12), [false, 15, "acrobatics", true, 0]);
  assert.deepEqual(outcome(10, 12, "athletics"), [true, 13, "athletics", false, 1], "its other skill, its other bonus");
});

test("physical dice settle it as rolled ones do, and each side keeps its own Advantage or Disadvantage", async t => {
  const poisoned = await contest(t, {target: ["poisoned"]});
  const picked = poisoned.play(["contest-skill", "athletics"], ["check-roll", 10]);
  assert.deepEqual([poisoned.state, picked].map(state => state.pendingRequests[0].payload.rollRequest.rollMode), ["normal", "disadvantage"]);
  const {play} = await contest(t);
  const typed = play(["contest-skill", "athletics"], ["check-roll", {natural: 10, provenance: {type: "physical", method: "physical"}}],
    ["contest-roll", {natural: 13, provenance: {type: "physical", method: "physical"}}]);
  assert.deepEqual([typed.results.checkResolution.success, typed.results.checkResolution.contest.total], [true, 14]);
});

test("what forces one side's outcome settles the contest with no roll asked", async t => {
  const forced = async options => {
    const {state} = await contest(t, options);
    return [pendingIds(state).length, state.results.checkResolution?.success, prone(state)];
  };
  assert.deepEqual(await forced({prepare: ({holder}) => { holder.statuses = new Set(["stunned"]); }}), [0, true, 1], "an Incapacitated opponent loses");
  const rule = (outcome, domain) => [{id: "forced", type: "RollOutcome", data: {domains: [domain], outcome}}];
  assert.deepEqual(await forced({source: [rule("automatic-failure", "check.athletics")]}), [0, false, 0]);
  const barred = await contest(t, {target: [rule("automatic-failure", "check.athletics")]});
  assert.equal(barred.state.pendingRequests[1].payload.defaultValue, "acrobatics");
  const lost = barred.play(["contest-skill", "athletics"], ["check-roll", 1]);
  assert.deepEqual([pendingIds(lost).length, lost.results.checkResolution.success], [0, true], "the skill it can't pass with");
});

test("the opponent's own situational rules are asked of its controller and change its roll", async t => {
  const {play} = await contest(t, {prepare: ({holder}) => Object.assign(holder, {
    getSituations: domains => (domains.includes("check.acrobatics") ? ["on ice"] : []),
    getStatistic: (domains, {context={}}={}) => runtimeStatistic(domains[0], 3 + (context.situations?.includes("on ice") ? 4 : 0))})});
  const asked = play(["contest-skill", "acrobatics"], ["check-roll", 10]);
  assert.deepEqual([pendingIds(asked), asked.pendingRequests[0].authority.userIds], [["situations:contest"], ["player-b", "gm-a"]]);
  const done = play(["contest-skill", "acrobatics"], ["check-roll", 10], ["situations:contest", {choices: {situations: ["on ice"]}}], ["contest-roll", 9]);
  assert.deepEqual([done.results.checkResolution.success, done.results.checkResolution.contest.total], [false, 16]);
});

const inspired = actor => { actor.effects = [{id: `inspired-${actor.id}`, name: "Inspired", flags: {wildpath: {conditionEffect: {conditionId: "inspired",
  metadata: {addDie: {faces: 8}}}}}}]; };

test("the losing side may add its held die, paid by its creature; the other side is then asked for its own", async t => {
  const {play, reply} = await contest(t, {prepare: ({mover, holder}) => { inspired(mover); inspired(holder); }});
  const rolled = play(["contest-skill", "acrobatics"], ["check-roll", 8], ["contest-roll", 5]);
  assert.deepEqual(pendingIds(rolled), ["heroic-inspiration:contest"], "13 against 8: the loser is asked");
  assert.deepEqual(rolled.pendingRequests[0].authority.userIds, ["player-b", "gm-a"]);
  const added = reply(reply(rolled, "heroic-inspiration:contest", "add:inspired-holder"), "check-roll:added:contest", {total: 6});
  assert.deepEqual(pendingIds(added), ["heroic-inspiration:check"], "14 beats 13: now the other side is losing");
  const kept = reply(added, "heroic-inspiration:check", "keep");
  assert.deepEqual([kept.results.checkResolution.success, kept.results.checkResolution.contest.total], [false, 14]);
  const answered = reply(reply(added, "heroic-inspiration:check", "add:inspired-mover"), "check-roll:added:check", {total: 2});
  assert.deepEqual([answered.results.checkResolution.success, answered.results.checkResolution.total], [true, 15]);
  const spent = answered.results.actionResult.mutationPlans.map(entry => entry.plan ?? entry).filter(plan => plan?.existingEffectId);
  assert.deepEqual(spent.map(plan => plan.target.actorRef), ["Actor.holder", "Actor.mover"]);
});

test("a contest's two rolls are told apart: on the card, in the prompt, and in test.resolved", async t => {
  const {play} = await contest(t, {prepare: ({holder}) => inspired(holder)});
  const [request] = play(["contest-skill", "acrobatics"], ["check-roll", 12]).pendingRequests;
  const view = createPromptViewModel({...request, payload: projectPendingRequestPayloadForChooser(request.type, request.payload)});
  assert.deepEqual([view.title, view.titleData.name], ["WILDPATH.PROMPT.Title.Draw", "holder"]);
  const done = play(["contest-skill", "acrobatics"], ["check-roll", 12], ["contest-roll", 12], ["heroic-inspiration:contest", "add:inspired-holder"],
    ["check-roll:added:contest", {total: 1}]);
  const {rolls} = sanitizeResolutionResultForTransport({state: done});
  assert.deepEqual(rolls.slice(0, 2).map(roll => roll.label.key), ["WILDPATH.CHAT.Roll.Check", "WILDPATH.CHAT.Roll.Opposed"]);
  assert.deepEqual(resolvedTests(done).map(({target, data}) => [target?.tokenId ?? null, data.skill, data.success, data.total, data.margin]),
    [[null, "athletics", true, 17, 1], ["holder-token", "acrobatics", false, 16, -1]]);
});

test("an opponent named by the Action (`by`) contests it, whoever it targets; one skill asks nothing", async t => {
  const action = {...definition, range: {type: "self"}, targeting: {type: "self"}, check: {skill: "athletics", skills: ["athletics", "acrobatics"],
    contest: {skills: ["athletics"], by: "Actor.holder"}}};
  const {state, reply, options} = await contest(t, {action, players: []});
  assert.deepEqual(pendingIds(state), ["check-skill"]);
  assert.equal(options.targetActors["Actor.holder"].id, "holder");
  const rolling = reply(state, "check-skill", "athletics");
  assert.deepEqual(pendingIds(rolling), ["check-roll", "contest-roll"], "both at once");
  assert.deepEqual([rolling.pendingRequests[0].payload.rollRequest.modifiers[0].value, rolling.pendingRequests[1].authority.userIds], [5, ["gm-a"]]);
});

test("a contest needs its opponent's skills, not a DC; a lost one moves nobody", () => {
  const codes = check => validateActionDefinition({...definition, check}).errors.map(entry => entry.path);
  assert.deepEqual(codes(definition.check), []);
  assert.deepEqual(codes({skill: "athletics", contest: {}}), ["check.contest"]);
  assert.deepEqual(codes({skill: "athletics"}), ["check.dc"]);
  const target = {actorRef: "Actor.a", tokenId: "a"};
  const moved = success => rolledTargets({targets: [target], results: {checkResolution: {success}, targetResolution: {targetContexts: [{target, selected: true}]}}}, {}).length;
  assert.deepEqual([moved(true), moved(false)], [1, 0]);
});

const conditions = state => (state.results.actionResult?.mutationPlans ?? []).filter(plan => plan.type === "conditionEffect")
  .map(plan => [plan.conditionId, plan.action, plan.target.tokenId ?? plan.target.id]);

test("in a 2014 world Grapple and both Shoves are contests won on the higher total; in a 2024 world they keep their save", async t => {
  for ( const [common, applied] of [["common:grapple", "grappled"], ["common:shove", "prone"], ["common:push", null]] ) {
    const {play} = await contest(t, {common});
    const played = mine => play(["contest-skill", "acrobatics"], ["check-roll", mine], ["contest-roll", 10]);
    const won = played(9);
    assert.deepEqual(conditions(won), applied ? [[applied, "create", "token:scene-contest.holder-token"]] : [], `${common}: 14 beats 13`);
    const tied = played(8);
    assert.deepEqual([tied.results.checkResolution.success, conditions(tied)], [false, []], `${common}: 13 ties 13`);
    if ( !applied ) assert.deepEqual([won, tied].map(state => pushedTargets(state, state.actionDefinition).length), [1, 0]);
    const modern = await contest(t, {common, rules: "2024"});
    assert.deepEqual(pendingIds(modern.state), ["save-roll"]);
  }
});

test("in a 2014 world Escape contests the grappler: the captive picks its skill, a tie keeps it held", async t => {
  setGlobal(t, "fromUuidSync", ref => (ref === "Actor.mover" ? grappler : null));
  let grappler = null;
  const grip = metadata => ({id: "grip", name: "Grappled", system: {type: "grappled"}, flags: {wildpath: {conditionEffect: {conditionId: "grappled",
    sourceRef: "uuid:Actor.mover", metadata: {escapeDC: 14, ...metadata}}}}});
  const held = (metadata, options={}) => contest(t, {common: "common:escape", user: "player-b", ...options,
    prepare: ({mover, holder}) => { grappler = options.gone ? null : mover; holder.effects = [grip(metadata)]; }});
  const {state, play, game, intent} = await held({escapeContest: true});
  assert.deepEqual([pendingIds(state), state.pendingRequests[0].authority.kind], [["check-skill"], "source-controller"]);
  const asked = play(["check-skill", "acrobatics"]);
  assert.deepEqual(asked.pendingRequests.map(entry => [entry.payload.rollRequest.metadata.skill, entry.payload.rollRequest.modifiers[0].value, entry.authority.kind]),
    [["acrobatics", 3, "source-controller"], ["athletics", 5, "specific"]]);
  assert.deepEqual(asked.pendingRequests[1].authority.userIds, ["player-a", "gm-a"], "the grappler's own controller, not its captive's");
  const ended = (mine, theirs) => conditions(play(["check-skill", "acrobatics"], ["check-roll", mine], ["contest-roll", theirs])).map(([id]) => id);
  assert.deepEqual([ended(13, 10), ended(12, 10)], [["grappled"], []], "16 beats 15; 15 ties 15");

  game.users.activeGM = null;
  assert.equal(await foundryCanCommitLocallyForIntent({intent, userId: "player-b", game}), false, "with no GM the grappler's roll reaches nobody");

  for ( const [why, plain] of [["a stat block's hold keeps its DC", await held({})], ["its grappler is gone", await held({escapeContest: true}, {gone: true})],
    ["2024 rules", await held({escapeContest: true}, {rules: "2024"})]] ) assert.deepEqual(pendingIds(plain.state), ["check-roll"], why);
});

/** A Grapple played across the GM's client and player-a's: who was asked for what, and the completed state. */
async function played(t, {players, messageModes={}}) {
  const {game, intent} = await contest(t, {common: "common:grapple", players});
  const seen = {gm: [], player: []};
  // Each rolls its d20, its request's own bonus added, and picks Athletics.
  const client = (who, natural) => ({rollProviders: [{...createTestRollProvider(), execute: request => {
    seen[who].push(request.type);
    return createTestRollProvider({result: {natural, total: natural + request.modifiers[0].value}}).execute(request);
  }}], promptPorts: [createTestPromptAdapter({id: "skill", queue: [request => {
    seen[who].push(request.payload.id);
    return {choices: {skill: "athletics"}};
  }]})], ...(messageModes[who] ? {rollContext: {messageMode: messageModes[who]}} : {})});
  const {state} = await completed(runtimeClients({game, gm: client("gm", 9), player: client("player", 10)}),
    {...intent, ...(messageModes.player ? {messageMode: messageModes.player} : {})});
  return {seen, state};
}

test("played across clients, the grappler's player rolls its check and the GM answers for the monster", async t => {
  const {seen, state} = await played(t, {players: []});
  assert.deepEqual(seen, {gm: ["skill", "skill-check"], player: ["skill-check"]});
  assert.deepEqual([state.results.checkResolution.total, state.results.checkResolution.contest.total], [15, 10]);
});

test("an opponent's connected player is asked before the GM, though the GM's id sorts first", async t => {
  assert.deepEqual((await played(t, {players: ["player-a"]})).seen, {gm: [], player: ["skill-check", "skill", "skill-check"]});
});

test("each side's roll is shown as its own roller's message mode says", async t => {
  for ( const [player, gm, shown] of [["public", "gm", ["public", "gm-only"]], ["blind", "public", ["blind", "public"]]] ) {
    const {state} = await played(t, {players: [], messageModes: {player, gm}});
    assert.deepEqual(sanitizeResolutionResultForTransport({state}).rolls.map(roll => roll.visibility), shown);
  }
});

test("a Charmed creature can't use a contest on its charmer, one that only pushes neither", async t => {
  for ( const common of ["common:push", "common:shove", "common:grapple"] ) {
    const {mover, holder, game, intent} = await contest(t, {common});
    mover.effects = [{id: "charm", statuses: new Set(["charmed"]), flags: {wildpath: {conditionEffect: {sourceRef: `uuid:${holder.uuid}`}}}}];
    const {ok, code} = await foundryActionIntentToStagedOptions({senderUserId: "player-a", game, intent});
    assert.deepEqual([ok, code], [false, "ACTION_REFUSED"], common);
  }
});

test("a contest its opponent's rules settle asks the acting creature nothing, so it pays nothing", async t => {
  const offers = actor => {
    actor.system.pools = [{id: "luck", label: "Luck", value: 1, max: 1}];
    actor.items.set("luck", {id: "luck", name: "Luck", system: {active: true}, flags: {wildpath: {rollModeOffer: {tests: ["check"], side: "self", add: "advantage", pool: "luck"}}}});
    Object.assign(actor, {getSituations: () => ["on ice"]});
  };
  assert.deepEqual(pendingIds((await contest(t, {prepare: ({mover}) => offers(mover)})).state), ["situations:check"], "else it is asked");
  const single = {...definition, check: {skill: "athletics", contest: {skills: ["athletics"]}}};
  const failure = [{id: "forced", type: "RollOutcome", data: {domains: ["check.athletics"], outcome: "automatic-failure"}}];
  for ( const [why, options] of [["Incapacitated", {prepare: ({mover, holder}) => { offers(mover); holder.statuses = new Set(["stunned"]); }}],
    ["its only skill fails", {action: single, target: [failure], prepare: ({mover}) => offers(mover)}]] ) {
    const {state} = await contest(t, options);
    assert.deepEqual([pendingIds(state), state.results.checkResolution.success, state.mutationPlans.filter(plan => plan.payerRef)], [[], true, []], why);
  }
});

test("a check's rules see what it is for: its Action's tags, its tool, what it ends or avoids, and where its creature stands", async t => {
  const seen = {};
  const action = {...definition, tags: ["knack"], check: {ability: "agility", tool: "smiths-tools", against: ["poisoned"], dc: {value: 10}}};
  const {options} = await contest(t, {action, prepare: ({mover, scene}) => {
    scene.flags = {wildpath: {environment: {water: true}}};
    mover.getStatistic = (domains, {tags, context}={}) => { if ( [domains].flat().includes("check") ) Object.assign(seen, {tags, context}); return null; };
    mover.getRollModes = (domains, {context}={}) => (domains.includes("check") && evaluatePredicate({all: [
      {tagsAll: ["knack", "tool:smiths-tools", "against:poisoned", "agility"]}, {equals: {path: "environment.water", value: true}}]}, context).ok
      ? [{mode: "advantage", source: null}] : []);
  }});
  assert.deepEqual([...new Set(seen.tags)], ["agility", "knack", "tool:smiths-tools", "against:poisoned"]);
  assert.deepEqual([seen.context.environment, seen.context.check.tool], [{water: true}, "smiths-tools"]);
  assert.equal(options.statistics?.check?.rollMode ?? options.check?.rollMode, "advantage");
  const refused = against => validateActionDefinition({...action, check: {...action.check, against}}).ok;
  assert.deepEqual([["poisoned"], "poisoned", [], [3]].map(refused), [true, false, false, false]);
});

test("a creature's Armor Class counts the rules that ask where it stands, as its attacker's roll meets it", async t => {
  const strike = {schemaVersion: 1, id: "action:swing", label: "Swing", costs: {allOf: []}, range: {type: "reach", distance: {value: 5, unit: "ft"}},
    targeting: {type: "single", required: true, count: 1}, attack: {type: "melee", statistic: "weapon"}};
  const swing = async environment => {
    const {state, reply} = await contest(t, {action: strike, prepare: ({holder, scene}) => {
      scene.flags = {wildpath: {environment}};
      holder.system.defenses = {ac: {value: 10}};
      holder.getStatistic = (domains, {context}={}) => (([domains].flat().includes("defense.ac") && context?.environment?.water)
        ? runtimeStatistic("defense.ac", 4) : null);
    }});
    return reply(state, "attack-roll", 12).results.attackResolution.results[0].outcome;
  };
  assert.deepEqual([await swing({}), await swing({water: true})], ["hit", "miss"]);
});

test("a contest's side may roll an ability or a d20 alone, and a tie may be the user's or nobody's", async t => {
  const tug = (contest, check={ability: "might"}) => ({...definition, check: {...check, contest},
    effects: ["success", "failure", "any"].map(policy => ({id: policy, type: "condition", conditionId: "prone", checkOutcomePolicy: policy}))});
  const both = tug({skills: ["agility", "d20"]}, {skills: ["d20"]});
  assert.equal(validateActionDefinition(both).ok, true);
  const values = ({holder}) => { holder.system.abilities = {agility: {value: 16}}; };
  const {state, play} = await contest(t, {action: both, prepare: values});
  const [own, pick] = state.pendingRequests;
  assert.deepEqual([own.payload.rollRequest.modifiers[0]?.value ?? 0, pick.payload.options.map(option => option.value), pick.payload.defaultValue], [0, ["agility", "d20"], "agility"]);
  const ended = (answers, from=play) => {
    const {success, contest: other} = from(...answers).results.checkResolution;
    return [success, other.success, other.total, other.ability, other.skill];
  };
  assert.deepEqual(ended([["contest-skill", "agility"], ["check-roll", 14], ["contest-roll", 10]]), [true, false, 13, "agility", null]);
  assert.deepEqual(ended([["contest-skill", "d20"], ["check-roll", 14], ["contest-roll", 14]]), [false, true, 14, null, null], "a tie changes nothing");
  const tie = async (rule, natural=14) => {
    const {play: go} = await contest(t, {action: tug({skills: ["d20"], ...(rule ? {tie: rule} : {})}, {skills: ["d20"]})});
    const done = go(["check-roll", 14], ["contest-roll", natural]);
    return [done.results.checkResolution.success, done.results.checkResolution.contest.success, done.results.effectResolution.conditionPlans.length];
  };
  assert.deepEqual([await tie(null), await tie("user"), await tie("nobody"), await tie("nobody", 15)], [[false, true, 2], [true, false, 2], [false, false, 1], [false, true, 2]]);
  const refused = check => validateActionDefinition(tug({skills: ["d20"], ...check.contest}, check)).ok;
  assert.deepEqual([{ability: "might", contest: {tie: "both"}}, {contest: {}}].map(refused), [false, false]);
});

test("a check may have to meet a number of its target's: its Armor Class, a passive score, or a value about it", async t => {
  const meets = async (dc, natural) => {
    const action = {...definition, check: {skill: "athletics", dc}};
    assert.equal(validateActionDefinition(action).ok, true);
    const {play} = await contest(t, {action, prepare: ({holder}) => {
      Object.assign(holder.system, {defenses: {ac: {value: 17}}, abilities: {might: {value: 18}, wits: {value: 14}}});
    }});
    return play(["check-roll", natural]).results.checkResolution.success;
  };
  // Athletics +5.
  const about = {type: "add", terms: [{type: "constant", value: 8}, {type: "related", creature: "target", value: {type: "ability-modifier", ability: "might"}}]};
  for ( const [dc, least] of [[{against: "ac"}, 12], [{against: "passive.perception"}, 7], [{valueExpression: about}, 7]] ) {
    assert.deepEqual([await meets(dc, least), await meets(dc, least - 1)], [true, false], JSON.stringify(dc));
  }
  assert.equal(validateActionDefinition({...definition, check: {skill: "athletics", dc: {against: "shoes"}}}).ok, false);
  assert.equal(validateActionDefinition({...definition, check: {skill: "athletics", dc: {against: "passive.percepton"}}}).ok, false, "no such skill");
});
