import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {WILDPATH} from "../module/config.mjs";
import {actionDefinitionActivationCost, actionDefinitionFromItem, validateActionDefinition} from "../module/helpers/action-definitions.mjs";
import {actionBarContext, actionUnavailableReason} from "../module/helpers/action-bar-context.mjs";
import {actionCombatStatistics, attackTags} from "../module/helpers/combat-statistics.mjs";
import {commonAction, commonActionId, commonActionRules} from "../module/helpers/common-actions.mjs";
import {automationTriggers} from "../module/adapters/foundry-v14-automation-dispatcher.mjs";
import {pushedTargets} from "../module/helpers/forced-movement.mjs";
import {evaluatePredicate} from "../module/helpers/predicates.mjs";
import {pruneActorPools} from "../module/helpers/migrations.mjs";
import {weaponAction, weaponActionGrants, weaponActionIds, weaponActionsSetting} from "../module/helpers/weapon-actions.mjs";
import {planStagedActionResolution} from "../module/resolvers/action-pipeline-resolver.mjs";
import {foundryActionIntentToStagedOptions, usedDefinitionActions} from "../module/resolvers/foundry-multiplayer-runtime.mjs";
import {WildPathActor, actorSystem, fakeActor, fakeGame, fakeScene, fakeTokenDocument, runtimeStatistic, setGlobal, targetActorSystem, withConditions} from "./fixtures/action-runtime.mjs";
import {FakeSquareGrid} from "./fixtures/foundry-grids.mjs";
import {packDocuments, srdItem} from "./fixtures/packed.mjs";
import {answer, pendingIds} from "./fixtures/pending-answers.mjs";
import {withGet} from "./fixtures/collection.mjs";

const weapon = (prefix, id="weapon", over={}) => ({...srdItem(prefix), id, effects: [], ...over});
const listOf = items => withGet([...items]);
const training = (weapons=["simple", "martial"], masteries=[]) => ({weapons, masteries});
const hero = (items, {type="character", trained=training()}={}) => ({id: "hero", uuid: "Actor.hero", type, items: listOf(items), effects: [],
  system: {...actorSystem(), training: trained, abilities: {might: {value: 16}, agility: {value: 14}}}});
const rowsOf = (actor, whose="characters") => weaponActionIds(actor, whose).map(id => id.split(":")[1]);

test("the setting is off unless it says whose, and off gives nothing", () => {
  const set = value => ({get: () => value});
  assert.deepEqual([null, set(undefined), set("characters"), set("all"), set("x"), {get() { throw new Error("not registered"); }}].map(weaponActionsSetting),
    ["off", "off", "characters", "all", "off", "off"]);
  const actor = hero([weapon("longsword-phb")]);
  assert.deepEqual([weaponActionIds(actor, "off"), weaponActionGrants(actor, "off"), commonAction(actor, "weapon:bleed:weapon")], [[], [], null]);
  assert.equal(commonActionRules(set("all")).weaponActions, "all");
});

test("each weapon has its own few, by its kind and damage; every one is a valid Action once per Short Rest", () => {
  const rows = (prefix, more) => rowsOf(hero([weapon(prefix)], more));
  assert.deepEqual(rows("longsword-phb"), ["bleed", "butt"]);
  assert.deepEqual(rows("greatsword-phb"), ["bleed", "sweep", "butt"]);
  assert.deepEqual(rows("maul-phb"), ["floor", "jar"]);
  assert.deepEqual(rows("rapier-phb"), ["gap", "slip"]);
  assert.deepEqual(rows("pike-phb"), ["gap", "rush", "drag"]);
  assert.deepEqual(rows("longbow-phb"), ["pin", "pierce"]);
  assert.deepEqual(rows("dagger-thrown"), []);
  const weapons = packDocuments("srd-items").filter(item => item.system?.definition?.attack?.weapon?.category);
  assert.ok(weapons.length > 60);
  const used = new Set();
  for ( const item of weapons ) {
    const actor = hero([{...item, id: "weapon"}]);
    const ids = weaponActionIds(actor, "characters");
    assert.ok(ids.length <= 4, item.name);
    for ( const id of ids ) {
      const {definition} = weaponAction(actor, id, {whose: "characters"}).system;
      const {ok, errors} = validateActionDefinition(definition);
      assert.equal(ok, true, `${item.name} ${id} ${JSON.stringify(errors)}`);
      const [, key] = id.split(":");
      used.add(key);
      for ( const way of definition.costs.anyOf ?? [definition.costs.allOf] ) assert.deepEqual(way.at(-1), {capability: `weapon-action.${key}`, amount: 1});
    }
  }
  assert.deepEqual([...used].sort(), Object.keys(WILDPATH.WEAPON_ACTIONS).sort(), "no row without a weapon");
});

test("only with a weapon its creature is proficient with, and a monster only when the GM says so", () => {
  const sword = weapon("longsword-phb");
  assert.deepEqual(rowsOf(hero([sword], {trained: training(["simple"])})), []);
  assert.deepEqual(rowsOf(hero([sword], {type: "npc"})), []);
  assert.deepEqual(rowsOf(hero([sword], {type: "npc"}), "all"), ["bleed", "butt"]);
  assert.deepEqual(rowsOf(hero([{...sword, system: {...sword.system, active: false}}])), [], "put away");
});

test("a row that does what the mastery in use does is left out", () => {
  const maul = weapon("maul-phb");
  assert.equal(maul.system.definition.attack.weapon.mastery, "topple");
  assert.deepEqual(rowsOf(hero([maul], {trained: training(undefined, ["maul"])})), ["jar"]);
});

test("its uses are a pool each, shared by its weapons, back after a Short Rest, kept while the weapon is put away", () => {
  const second = weapon("greatsword-phb", "second");
  const grants = weaponActionGrants(hero([weapon("longsword-phb"), {...second, system: {...second.system, active: false}}]), "characters");
  assert.deepEqual(grants.map(({data}) => [data.resourceId, data.maximum, data.recovery]),
    [["weapon-action.bleed", 1, "shortRest"], ["weapon-action.butt", 1, "shortRest"], ["weapon-action.sweep", 1, "shortRest"]]);
});

test("a use made with a weapon since handed over or dropped stays spent until a rest, whoever takes it back; an unspent one goes", () => {
  const actor = hero([]);
  actor.system.pools = [{id: "weapon-action.bleed", value: 0}, {id: "weapon-action.butt", value: 1}, {id: "weapon-action.unknown", value: 0}];
  const held = (whose="characters") => weaponActionGrants(actor, whose).map(({data}) => data.resourceId);
  assert.deepEqual([held(), held("off")], [["weapon-action.bleed"], []]);
  // With no grant its maximum was 0, and its prepared value with it: the stored one is read.
  const stored = {...actor, _source: {system: {pools: [{id: "weapon-action.bleed", value: 1}]}}};
  assert.deepEqual(weaponActionGrants(stored, "characters"), []);
  assert.deepEqual(weaponActionGrants({...actor, type: "npc"}, "characters"), []);
});

/** The real Actor with these Items, in a running combat. */
function armed(t, items, {masteries=[], action=1, used={}}={}) {
  setGlobal(t, "game", {combat: {id: "c", round: 1, turn: 0, started: true}, settings: {get: (_scope, key) => ((key === "rulesVersion") ? "2024" : false)}});
  const actor = Object.assign(Object.create(WildPathActor.prototype), {id: "hero", uuid: "Actor.hero", type: "character", effects: [], items: listOf(items),
    allApplicableEffects: () => [], statuses: new Set(), flags: {wildpath: {onceUsed: used}},
    system: {abilities: {might: {value: 16}, agility: {value: 8}}, training: training(undefined, masteries), details: {level: 1}, pools: [],
      resources: {action: {value: action, max: 1}, bonus: {value: 1, max: 1}}}});
  for ( const item of items ) Object.assign(item, {actor, uuid: `Actor.hero.Item.${item.id}`});
  return actor;
}

test("every weapon's own rules, a magic one's +3 too, count on its weapon actions", t => {
  let magic = 0;
  const numbers = (actor, item) => {
    const {attack, damage} = actionCombatStatistics(actor, actionDefinitionFromItem(item).definition, {item});
    return [attack.statistic.totalModifier, damage?.modifierTotal, damage?.extraComponents];
  };
  for ( const item of packDocuments("srd-items").filter(entry => entry.system?.definition?.attack?.weapon?.category) ) {
    const own = {...item, id: "weapon"};
    const actor = armed(t, [own]);
    for ( const id of weaponActionIds(actor, "characters") ) {
      const action = weaponAction(actor, id, {whose: "characters"});
      // An area's leaves the ability modifier out of the damage.
      if ( action.system.definition.attack.abilityDamage === false ) continue;
      assert.deepEqual(numbers(actor, action), numbers(actor, own), `${item.name} ${id}`);
      if ( item.system.ruleElements?.length ) magic++;
    }
  }
  assert.ok(magic > 20);
});

test("Cleave's extra attack, at one creature near the first, can bleed but is no sweep", t => {
  const actor = armed(t, [weapon("greataxe-phb")], {masteries: ["greataxe"], action: 0, used: {"opens:cleave:weapon": "c:1:0 foe"}});
  const opened = row => actionDefinitionFromItem(weaponAction(actor, `weapon:${row}:weapon`, {whose: "characters"})).definition;
  assert.deepEqual(opened("bleed").costs.allOf.map(({capability}) => capability), ["weapon-action.bleed"], "its use is still spent");
  assert.deepEqual([opened("sweep").metadata.openedAttack, opened("sweep").costs.allOf[0].capability], [undefined, "action"]);
});

test("a rule on one form of a weapon, a pact's proficiency, gives its other form the weapon actions too", () => {
  const actor = {...hero([weapon("longsword-phb", "one"), weapon("longsword-two", "two")], {trained: training(["simple"])}),
    getProficiencies: domains => (domains.includes("weapon.one") ? [{level: "full"}] : [])};
  assert.deepEqual(weaponActionIds(actor, "characters"), ["weapon:bleed:one", "weapon:butt:one", "weapon:bleed:two", "weapon:butt:two"]);
});

test("a reaction that uses the answered attack again uses the weapon, not its weapon action", () => {
  const state = {actionDefinition: {uses: [{action: "answered"}]}, source: {tokenId: "hero"}, results: {},
    sourceEvent: {source: {tokenId: "hero"}, data: {action: {id: "common-weapon:bleed:weapon", uuid: "common:weapon:bleed:weapon"}}}};
  assert.deepEqual(usedDefinitionActions(state).map(({actionId}) => actionId), ["weapon"]);
});

test("the Actor grants those pools by the world setting", t => {
  let whose = "characters";
  setGlobal(t, "game", {settings: {get: (_scope, key) => ((key === "weaponActions") ? whose : null)}, i18n: {localize: key => key}});
  const actor = Object.assign(Object.create(WildPathActor.prototype), {});
  for ( const [key, value] of Object.entries(hero([weapon("maul-phb")])) ) Object.defineProperty(actor, key, {value, configurable: true});
  const pools = () => actor.getGrantedResources().filter(({id}) => id.startsWith("weapon-action.")).map(({id, maximum, recovery}) => [id, maximum, recovery]);
  assert.deepEqual(pools(), [["weapon-action.floor", 1, "shortRest"], ["weapon-action.jar", 1, "shortRest"]]);
  whose = "off";
  assert.deepEqual(pools(), []);
});

test("a client names one, the authority builds it: a made-up row, weapon or shape is nothing", () => {
  const actor = hero([weapon("longsword-phb")]);
  const made = id => commonAction(actor, id, {weaponActions: "characters"});
  assert.equal(commonActionId("common:weapon:bleed:weapon"), "weapon:bleed:weapon");
  assert.ok(made("weapon:bleed:weapon"));
  for ( const id of ["weapon:nothing:weapon", "weapon:bleed:other", "weapon:jar:weapon", "weapon:bleed", "weapon:toString:weapon"] ) assert.equal(made(id), null, id);
});

test("its tooltip says what it does, and nothing of its weapon, which may be unidentified", () => {
  const lang = JSON.parse(readFileSync(new URL("../lang/en.json", import.meta.url), "utf8"));
  const localize = key => key.split(".").reduce((node, part) => node?.[part], lang);
  for ( const [key, {hint}] of Object.entries(WILDPATH.WEAPON_ACTIONS) ) assert.ok(localize(hint), key);
  const item = weapon("longsword-phb");
  const {system} = weaponAction(hero([{...item, system: {...item.system, description: "Secret"}}]), "weapon:bleed:weapon", {whose: "characters", localize});
  assert.equal(system.description, "On a hit, the target makes the save or is Bleeding: 1d4 damage at the start of each of its next 3 turns. Once per Short Rest, whichever weapon makes it.");
});

test("what counts on the weapon counts on its weapon action, and the DC is the attack's", () => {
  const actor = hero([weapon("longsword-phb")]);
  const action = weaponAction(actor, "weapon:bleed:weapon", {whose: "characters"});
  const {definition} = actionDefinitionFromItem(action);
  assert.equal(definition.save.dc.value, 8 + 3 + 2, "Might 16, Proficiency Bonus +2");
  const {tags} = attackTags(actor, definition, {item: action});
  assert.ok(tags.includes("weapon:weapon"), tags.join(" "));
});

test("another module's row works with no code", t => {
  WILDPATH.WEAPON_ACTIONS.dazzle = {name: "Dazzle", img: "x.svg", when: {tagsAll: ["base:rapier"]}, action: {save: {ability: "fortitude", onHit: true, dc: {value: 12}},
    effects: [{id: "blinded", type: "condition", conditionId: "blinded", saveOutcomePolicy: "failure"}]}};
  t.after(() => { delete WILDPATH.WEAPON_ACTIONS.dazzle; });
  const actor = hero([weapon("rapier-phb")]);
  assert.deepEqual(rowsOf(actor), ["gap", "slip", "dazzle"]);
  const {definition} = weaponAction(actor, "weapon:dazzle:weapon", {whose: "characters"}).system;
  assert.deepEqual([validateActionDefinition(definition).ok, definition.label, definition.save.dc.value], [true, "Dazzle", 12]);
});

test("`save.onHit` is true or false, on an Action with an attack", () => {
  const {definition} = weapon("longsword-phb").system;
  const valid = (onHit, over={}) => validateActionDefinition({...definition, ...over, save: {ability: "might", dc: {value: 12}, onHit}}).ok;
  assert.deepEqual([valid(true), valid(false), valid("yes"), valid(true, {attack: undefined})], [true, true, false, false]);
});

/** The hero's weapon action `row` with `item`, declared on creatures at `at` (fields to its right; the first a foe, a second an ally) and planned. */
async function used(t, item, row, {at=[1], conditions=[], pool=1, trained}={}) {
  setGlobal(t, "CONFIG", {WILDPATH});
  const scene = fakeScene(new FakeSquareGrid(), {id: "scene-weapon"});
  const own = hero([weapon(item), {...weapon("arrows-phb", "arrows"), name: "Arrows"}], {trained});
  const actor = withConditions(fakeActor("hero", {system: {...own.system, pools: [{id: `weapon-action.${row}`, label: row, value: pool, max: 1}]},
    statistics: domain => (domain.startsWith("attack") ? runtimeStatistic(domain, 5) : null)}), ...conditions);
  Object.assign(actor, {items: own.items, statuses: new Set(conditions)});
  for ( const each of actor.items ) Object.assign(each, {actor, uuid: `${actor.uuid}.Item.${each.id}`});
  const others = at.map((_, index) => fakeActor(`foe-${index}`, {system: targetActorSystem(40, 40, {ac: 14}), statistics: domain => runtimeStatistic(domain, 0)}));
  const tokens = [actor, ...others].map((each, index) => fakeTokenDocument({id: `${each.id}-token`, actor: each, scene, offset: {i: index ? at[index - 1] : 0, j: 0},
    disposition: (index === 1) ? -1 : 1}));
  for ( const token of tokens ) Object.assign(token, {name: token.actor.id}).actor.tokens = [token];
  scene.tokens = withGet(tokens);
  const game = fakeGame({actors: [actor, ...others], scenes: [scene]});
  game.settings = {get: (_scope, key) => ((key === "weaponActions") ? "characters" : null)};
  const intent = {actorRef: actor.uuid, actionRef: `common:weapon:${row}:weapon`, targetRefs: at.map((_, index) => ({actorRef: others[index].uuid, tokenId: `foe-${index}-token`, sceneId: scene.id}))};
  const {definition} = weaponAction(actor, `weapon:${row}:weapon`, {whose: "characters"}).system;
  if ( definition.targeting.type === "area" ) Object.assign(intent, {targetRefs: [], area: {points: [{x: 50, y: 50}, {x: 300, y: 50}]}});
  const resolved = await foundryActionIntentToStagedOptions({senderUserId: "player-a", game, intent});
  if ( !resolved.ok ) return {resolved};
  const planned = planStagedActionResolution({...resolved.options, services: resolved.services});
  return {resolved, planned, state: planned.state, play: (...answers) => answers.reduce((state, [suffix, value]) =>
    answer(state, suffix, suffix.includes("damage") ? {total: value} : {natural: value}, {services: resolved.services}), planned.state)};
}

/** The conditions and effects a finished Action applies, and who it moves. */
const applied = state => state.mutationPlans.filter(plan => plan.type === "conditionEffect").map(plan => plan.definition?.name);
const moved = state => (state.actionDefinition.push ? pushedTargets(state, state.actionDefinition) : []).map(({tokenId}) => tokenId);
const spent = state => JSON.stringify(state.mutationPlans.find(plan => plan.type === "resourcePayment"));

test("a hit asks its target's save, whose failure bleeds; a miss asks nobody, and spends the use all the same", async t => {
  const {state, play} = await used(t, "longsword-phb", "bleed");
  assert.deepEqual(pendingIds(state), ["attack-roll"]);
  const failed = play(["attack-roll", 15], ["save-roll", 2], ["damage-roll", 8]);
  assert.deepEqual([failed.status, applied(failed)], ["ready-to-commit", ["WILDPATH.CONDITIONS.Bleeding"]]);
  const saved = play(["attack-roll", 15], ["save-roll", 20], ["damage-roll", 8]);
  assert.deepEqual([saved.status, applied(saved), saved.results.damageResolution.results[0].total], ["ready-to-commit", [], 8], "the hit's damage is whole");
  const {duration, ruleElements, ruleElements: [{data}]} = failed.mutationPlans.find(plan => plan.type === "conditionEffect").definition;
  assert.deepEqual([duration.value, duration.units, data.event, data.action.damage[0].expression, data.action.damage[0].damageType],
    [3, "rounds", "turn.started", {type: "dice", number: 1, faces: 4}, "bleeding"], "1d4 at the start of its next 3 turns");
  assert.equal(data.action.metadata.sourceless, true, "as the Bleeding condition's: what the bleeding creature's rules add to its own damage does not count");
  const bleeding = {id: "foe", items: [], effects: [{id: "bleeding", type: "effect", name: "Bleeding", system: {ruleElements}}], system: {}};
  assert.deepEqual(automationTriggers(bleeding, {type: "turn.started", data: {}}).map(({label}) => label), ["Bleeding"]);
  const missed = play(["attack-roll", 2]);
  assert.deepEqual([missed.status, applied(missed), missed.results.saveResolution.failures], ["ready-to-commit", [], []]);
  for ( const done of [failed, missed] ) assert.match(spent(done), /weapon-action\.bleed/);
});

test("what a weapon action's effects are and do is named in words, a bleeding turn's card too", t => {
  setGlobal(t, "CONFIG", {WILDPATH});
  const localize = key => key.split(".").at(-1);
  const {definition} = weaponAction(hero([weapon("longsword-phb")]), "weapon:bleed:weapon", {localize, whose: "characters"}).system;
  const [effect] = definition.effects.filter(({slug}) => slug === "bleeding-cut");
  assert.deepEqual([effect.name, effect.ruleElements[0].data.action.label], ["Bleeding", "Bleeding"]);
});

test("each row does its thing on a hit", async t => {
  const outcome = async (item, row, at, ...answers) => {
    const done = (await used(t, item, row, {at})).play(["attack-roll", 15], ...answers);
    assert.equal(done.status, "ready-to-commit", `${row}: ${pendingIds(done)}`);
    return [applied(done), moved(done)];
  };
  const [save, saved] = [["save-roll", 2], ["save-roll", 20]];
  const name = key => `WILDPATH.WEAPONACTION.${key}`;
  assert.deepEqual(await outcome("maul-phb", "floor", [1], save, ["damage-roll", 8]), [["WILDPATH.CONDITIONS.Prone"], []]);
  assert.deepEqual(await outcome("maul-phb", "jar", [1], save, ["damage-roll", 8]), [[name("Jarred")], []]);
  assert.deepEqual(await outcome("longsword-phb", "butt", [1], save, ["damage-roll", 5]), [[name("ShakenGuard")], []]);
  assert.deepEqual(await outcome("rapier-phb", "gap", [1], ["damage-roll", 5]), [[name("GuardOpen")], []]);
  assert.deepEqual(await outcome("rapier-phb", "slip", [1], ["damage-roll", 5]), [[name("Slipping")], []]);
  assert.deepEqual(await outcome("longbow-phb", "pin", [3], save, ["damage-roll", 5]), [[name("Pinned")], []]);
  assert.deepEqual(await outcome("pike-phb", "drag", [2], save, ["damage-roll", 5]), [[], ["foe-0-token"]]);
  assert.deepEqual(await outcome("pike-phb", "drag", [2], saved, ["damage-roll", 5]), [[], []]);
  assert.deepEqual(await outcome("spear-phb", "rush", [4], ["damage-roll", 5]), [[], ["foe-0-token"]], "its user goes to whom it hit");
});

test("a push without `on` beside a save for the hit moves whoever is hit: the Push mastery is not its save's", () => {
  const save = {ability: "fortitude", dc: {value: 12}, onHit: true};
  const state = {results: {attackResolution: {hits: [{target: {tokenId: "foe"}}]}, saveResolution: {failures: [], successes: [{target: {tokenId: "foe"}}]}}};
  assert.deepEqual(pushedTargets(state, {attack: {}, save, push: {distance: 10}}), [{tokenId: "foe"}]);
  assert.deepEqual(pushedTargets(state, {attack: {}, save, push: {distance: 10, on: "failure"}}), []);
});

test("a sweep and a shot through reach every creature there, an ally too, with one attack roll, without the ability modifier", async t => {
  for ( const [item, row, at] of [["greatsword-phb", "sweep", [1, 1]], ["longbow-phb", "pierce", [2, 5]]] ) {
    const {play} = await used(t, item, row, {at});
    const hit = play(["attack-roll", 15]);
    assert.equal(hit.results.attackResolution.hits.length, 2, row);
    assert.equal(hit.pendingRequests[0].payload.rollRequest.definition.modifierTotal, 0, row);
  }
});

test("a used one is refused until a rest, and a rush while Prone", async t => {
  const again = await used(t, "longsword-phb", "bleed", {pool: 0});
  assert.ok(!again.resolved.ok || !again.planned.ok);
  const down = await used(t, "spear-phb", "rush", {at: [4], conditions: ["prone"]});
  assert.deepEqual([down.resolved.ok, down.resolved.reason], [false, "WILDPATH.ACTIONBAR.Reason.CantRush"]);
  const {system} = commonAction(hero([weapon("spear-phb")]), "weapon:rush:weapon", {weaponActions: "characters"});
  const free = caps => evaluatePredicate(system.definition.requires, {conditions: [], actor: {system: {resourceCaps: caps}}}).ok;
  assert.deepEqual([free({}), free({movement: 0})], [true, false], "with Speed 0, whatever made it so");
});

test("on the bar they stand beside their weapon, not among the common actions, and their uses are no counters", () => {
  // As the Item document does, each names what it costs.
  const actor = hero([weapon("longsword-phb"), weapon("maul-phb", "maul")].map(item => ({...item, activationCost: actionDefinitionActivationCost(item.system.definition)})));
  actor.system.pools = [{id: "weapon-action.bleed", label: "Bleeding Cut", value: 0, max: 1}, {id: "weapon-action.butt", label: "Butt Strike", value: 1, max: 1},
    {id: "weapon-action.floor", label: "Knock Down", value: 1, max: 1}, {id: "weapon-action.jar", label: "Jarring Blow", value: 1, max: 1}, {id: "luck", label: "Luck", value: 1, max: 1}];
  const common = ["dash", ...weaponActionIds(actor, "characters")].map(id => commonAction(actor, id, {weaponActions: "characters"}));
  const {groups, counters} = actionBarContext({actor, common});
  assert.deepEqual(groups.map(group => [group.id, group.actions.length]), [["action", 2], ["common", 1]]);
  const [sword, maul] = groups[0].actions;
  assert.deepEqual([sword, maul].map(entry => entry.weaponActions.map(({id, enabled}) => [id, enabled])),
    [[["common-weapon:bleed:weapon", false], ["common-weapon:butt:weapon", true]], [["common-weapon:floor:maul", true], ["common-weapon:jar:maul", true]]]);
  assert.deepEqual(sword.weaponActions[0].reason, {key: "WILDPATH.ACTIONBAR.Reason.Spent", name: "Bleeding Cut"});
  assert.ok(sword.costs.split(" ").includes("economy.bonus-action"), "its Butt Strike shows with the Bonus Actions");
  assert.deepEqual(counters.pools.map(({id}) => id), ["luck"]);
  const why = id => actionUnavailableReason({actor, action: common.find(action => action.id === id)});
  assert.deepEqual([why("common-weapon:bleed:weapon")?.key, why("common-weapon:butt:weapon")], ["WILDPATH.ACTIONBAR.Reason.Spent", null]);
});

test("a weapon with several forms has each of its weapon actions once: with two hands, or with one while it can't", () => {
  const shown = ({shield=false, items=[weapon("longsword-phb", "one"), weapon("longsword-two", "two")]}={}) => {
    const actor = {...hero(items.map(item => ({...item, activationCost: actionDefinitionActivationCost(item.system.definition)}))),
      forbiddingRule: definition => ((shield && definition?.attack?.properties?.includes("two-handed")) ? {name: "Shield"} : null)};
    const common = ["opportunity", ...weaponActionIds(actor, "characters")].map(id => commonAction(actor, id, {weaponActions: "characters"}));
    const {groups} = actionBarContext({actor, common});
    assert.deepEqual(groups.at(-1).actions.map(({id}) => id), ["common-opportunity"], "the Opportunity Attack stays a common action");
    return groups[0].actions.map(({id, weaponActions=[]}) => [id, weaponActions.map(entry => entry.id.split(":")[1])]);
  };
  assert.deepEqual(shown(), [["one", []], ["two", ["bleed", "butt"]]]);
  assert.deepEqual(shown({shield: true}), [["one", ["bleed", "butt"]], ["two", []]]);
  const hammer = shown({items: [weapon("warhammer-phb", "one"), weapon("warhammer-two", "two")], shield: true});
  assert.deepEqual(hammer, [["one", ["floor"]], ["two", ["jar"]]], "one only its two-handed form has stays there");
  assert.deepEqual(shown({items: [weapon("longsword-phb", "a"), weapon("longsword-two", "a2"), weapon("longsword-phb", "b"), weapon("longsword-two", "b2")]}),
    [["a", []], ["a2", ["bleed", "butt"]], ["b", []], ["b2", ["bleed", "butt"]]], "a second Longsword has its own");
});

test("an Opportunity Attack used directly has its weapon's own numbers, a magic one's +3 too", t => {
  let magic = 0;
  for ( const item of packDocuments("srd-items").filter(entry => entry.system?.definition?.attack?.weapon?.category && (entry.system.definition.attack.type === "melee")) ) {
    const own = {...item, id: "weapon"};
    const actor = armed(t, [own]);
    const action = commonAction(actor, "opportunity");
    if ( action.weaponItem !== "weapon" ) continue;
    const [direct, plain] = [action, own].map(used => {
      const {attack, damage} = actionCombatStatistics(actor, actionDefinitionFromItem(used).definition, {item: used});
      return [attack.statistic.totalModifier, damage?.modifierTotal, damage?.extraComponents];
    });
    assert.deepEqual(direct, plain, item.name);
    if ( item.system.ruleElements?.length ) magic++;
  }
  assert.ok(magic > 20);
});

test("deleting another Item keeps the uses of a weapon action still had, and drops one no longer had", async () => {
  const pools = ["weapon-action.bleed", "weapon-action.jar"].map(id => ({id, value: 0, max: 1}));
  const updates = [];
  await pruneActorPools({toObject: () => ({system: {pools}}), items: [], effects: [], getGrantedResources: () => [{id: "weapon-action.bleed"}],
    update: async changes => { updates.push(changes); }});
  assert.deepEqual(updates, [{"system.pools": [pools[0]]}]);
});
