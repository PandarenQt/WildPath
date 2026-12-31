import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {actionBarContext} from "../module/helpers/action-bar-context.mjs";
import {srdItem} from "./fixtures/packed.mjs";
import {restoreGlobals, setGlobals} from "./fixtures/restore-globals.mjs";
import {tips} from "./fixtures/tips.mjs";
import {withGet} from "./fixtures/collection.mjs";

const action = (id, capability) => ({id, type: "action", name: id, img: `icons/${id}.svg`,
  system: {getActivationCost: () => ({allOf: [{capability, amount: 1}]})}});

function creature({action: actions=1}={}) {
  return {
    name: "Hero", img: "hero.webp",
    items: [action("Strike", "action"), action("Jab", "bonus-action"), {id: "cloak", type: "gear", name: "Cloak"}],
    effects: [{system: {type: "exhaustion", level: 2}}, {system: {type: "prone"}}, {system: {type: "blinded"}, disabled: true}],
    system: {resources: {movement: {value: 30, max: 30}, reaction: {value: 1, max: 1}, bonus: {value: 1, max: 1},
      action: {value: actions, max: 1}}, pools: [{id: "ki", label: "Ki", value: 2, max: 3}]}
  };
}
const conditions = [{id: "prone", name: "Prone", img: "prone.svg"}, {id: "exhaustion", name: "Exhaustion", img: "ex.svg", stacking: true},
  {id: "blinded", name: "Blinded", img: "blind.svg"}];

test("the action bar shows the economy counters first, then pools, and Actions grouped by what they cost", () => {
  const bar = actionBarContext({actor: creature(), conditions});
  assert.deepEqual(bar.resources.map(resource => [resource.id, resource.current, resource.maximum]), [
    ["economy.action", 1, 1], ["economy.bonus-action", 1, 1], ["economy.reaction", 1, 1], ["economy.movement", 30, 30], ["ki", 2, 3]]);
  assert.deepEqual(bar.groups.map(group => [group.id, group.label, group.actions.map(entry => [entry.label, entry.enabled])]), [
    ["action", "WILDPATH.ACTIONBAR.Group.action", [["Strike", true]]],
    ["bonus-action", "WILDPATH.ACTIONBAR.Group.bonus", [["Jab", true]]]], "gear is not an Action");
  // An Action a pool of its own pays for is listed under that pool's name, not its id ("Hunters Prey").
  const hunter = creature();
  hunter.system.pools.push({id: "hunters-prey", label: "Hunter's Prey", value: 1, max: 1});
  hunter.items = [...hunter.items, action("Choose", "hunters-prey")];
  assert.equal(actionBarContext({actor: hunter, conditions}).groups.find(group => group.id === "hunters-prey").label, "Hunter's Prey");
});

test("the action bar shows Hit Points, Temporary Hit Points, and at 0 the death saves of a creature that makes them", () => {
  const bar = (health, {type="character", deathSaves={successes: 1, failures: 2}}={}) => {
    const actor = {...creature(), type};
    actor.system.resources.health = health;
    actor.system.deathSaves = deathSaves;
    return actionBarContext({actor, conditions});
  };
  const hurt = bar({value: 7, max: 44, temp: 5});
  assert.deepEqual([hurt.health, hurt.deathSaves], [{value: 7, max: 44, temp: 5}, null], "no death saves while standing");
  assert.equal(bar({value: 7, max: 44}).health.temp, 0);
  assert.equal(actionBarContext({actor: creature(), conditions}).health, null, "a creature without Hit Points");
  const down = bar({value: 0, max: 44, temp: 0});
  assert.deepEqual([down.deathSaves.successPips, down.deathSaves.failurePips], [[true, false, false], [true, true, false]]);
  assert.equal(bar({value: 0, max: 7}, {type: "npc"}).deathSaves, null, "a monster at 0 dies");
  const template = readFileSync(new URL("../templates/hud/action-bar.hbs", import.meta.url), "utf8");
  for ( const shown of ["value=health.value max=health.max", "temp=health.temp", "deathSaves.successPips", "deathSaves.failurePips"] ) {
    assert.ok(template.includes(shown), shown);
  }
});

test("a summoning spell with only slots too low to summon anything is greyed out, saying so", () => {
  const entry = level => {
    const actor = creature();
    actor.items = [{...srdItem("find-steed-summon-flying-steed"), id: "steed"}];
    actor.system.pools = [2, level].map(slot => ({id: `spell-slot.${slot}`, label: `Level ${slot} spell slots`, value: 1, max: 1}));
    return actionBarContext({actor, conditions}).groups.flatMap(group => group.actions).find(action => action.id === "steed");
  };
  assert.deepEqual([entry(3).enabled, entry(3).reason.key], [false, "WILDPATH.REFUSAL.SummonsNothing"]);
  assert.deepEqual([entry(4).enabled, entry(4).spends], [true, "spell-slot.4"], "the slot it would spend, not the level 2 one");
});

test("a spent Action greys out its Actions with the reason, and the bar shows active conditions with levels", () => {
  const bar = actionBarContext({actor: creature({action: 0}), conditions});
  const strike = bar.groups.find(group => group.id === "action").actions[0];
  assert.deepEqual([strike.enabled, typeof strike.disabledCode, strike.spends], [false, "string", ""], "it marks no counter");
  assert.equal(bar.resources[0].depleted, true);
  assert.deepEqual(bar.conditions.map(condition => [condition.id, condition.level]), [["prone", null], ["exhaustion", 2]],
    "a disabled condition effect is not shown");
});

test("an Action an effect caps at 0 (Incapacitated) reads as spent and unavailable, with a tooltip saying why", () => {
  const hero = creature();
  hero.system.resources.action = {value: 0, max: 0};
  hero.system.resources.movement = {value: 5, max: 5};
  hero.system.resourceCaps = {action: 0, movement: 5};
  const resources = new Map(actionBarContext({actor: hero, conditions}).resources.map(resource => [resource.id, resource]));
  assert.deepEqual([resources.get("economy.action").depleted, resources.get("economy.action").capped], [true, true]);
  assert.deepEqual([resources.get("economy.movement").depleted, resources.get("economy.movement").capped], [false, true],
    "a cap above 0 limits the resource but leaves it usable");
  assert.deepEqual([resources.get("economy.bonus-action").depleted, resources.get("economy.bonus-action").capped], [false, false]);
  const wolf = creature();
  wolf.system.resources.movement = {value: 30, max: 30};
  wolf.system.resourceCaps = {movement: 40};
  assert.equal(actionBarContext({actor: wolf, conditions}).resources.find(resource => resource.id === "economy.movement").capped,
    false, "a cap above the Speed (a Werewolf's 40-foot wolf form on a Speed of 30) limits nothing");
  const uncapped = creature();
  uncapped.system.resources.action = {value: 0, max: 0};
  assert.equal(actionBarContext({actor: uncapped, conditions}).resources[0].depleted, false, "a resource it never had is not spent");
});

test("a creature something leaves without Actions is told what: on the counter, and by each Action it can't take", async () => {
  const {actionUnavailableReason} = await import("../module/helpers/action-bar-context.mjs");
  const hero = creature();
  Object.assign(hero.system.resources, {action: {value: 0, max: 0}, bonus: {value: 0, max: 0}, movement: {value: 5, max: 5}});
  Object.assign(hero.system, {resourceCaps: {action: 0, bonus: 0, movement: 5}});
  hero.resourceCapNames = id => ({action: ["COND.Stunned", "Slowed"], bonus: ["COND.Stunned"], movement: ["Mud"]})[id] ?? [];
  const localize = key => ({"COND.Stunned": "Stunned", "WILDPATH.RESOURCES.Action": "Action", "WILDPATH.RESOURCES.BonusAction": "Bonus Action",
    "WILDPATH.RESOURCES.Movement": "Movement"})[key] ?? key;
  const {resources, groups} = actionBarContext({actor: hero, conditions, localize});
  const cap = id => resources.find(resource => resource.id === `economy.${id}`).cap;
  assert.deepEqual([cap("action"), cap("movement"), cap("reaction")], [
    {key: "WILDPATH.ACTIONBAR.Blocked", name: "Action", by: "Stunned and Slowed"}, {key: "WILDPATH.ACTIONBAR.LoweredBy", name: "Movement", by: "Mud"}, undefined]);
  assert.deepEqual(groups.flatMap(group => group.actions).map(entry => entry.reason), [
    {key: "WILDPATH.ACTIONBAR.Blocked", name: "Action", by: "Stunned and Slowed"}, {key: "WILDPATH.ACTIONBAR.Blocked", name: "Bonus Action", by: "Stunned"}]);
  // A vehicle's Action its crew pays for: what blocks the one who pays.
  const oar = {...action("Row", "movement"), system: {...action("Row", "movement").system, definition: {controllerCosts: [{capability: "action", amount: 1}]}}};
  const boat = {...creature(), items: [oar]};
  assert.deepEqual(actionUnavailableReason({actor: boat, action: oar, controller: hero, localize}),
    {key: "WILDPATH.ACTIONBAR.Blocked", name: "Action", by: "Stunned and Slowed"});
});

test("a cost larger than what is left says how much it needs and how much is left, not that nothing is", () => {
  const monk = creature();
  const costs = (id, ...allOf) => ({id, type: "action", name: id, system: {getActivationCost: () => ({allOf})}});
  monk.items = [costs("Three", {capability: "ki", amount: 3}), costs("Both", {capability: "ki", amount: 3}, {capability: "reaction", amount: 1}),
    {...costs("Either"), system: {getActivationCost: () => ({anyOf: [[{capability: "ki", amount: 4}], [{capability: "ki", amount: 3}]]})}}];
  const reason = id => actionBarContext({actor: monk, conditions}).groups.flatMap(group => group.actions).find(entry => entry.id === id).reason;
  const short = {key: "WILDPATH.ACTIONBAR.Reason.TooFew", name: "Ki", need: 3, left: 2};
  assert.deepEqual([reason("Three"), reason("Either")], [short, short], "the cheaper way of two");
  monk.system.resources.reaction.value = 0;
  assert.deepEqual(reason("Both"), {key: "WILDPATH.ACTIONBAR.Reason.Spent", name: "WILDPATH.RESOURCES.Reaction"}, "what is gone comes first");
  monk.system.pools[0].value = 0;
  assert.deepEqual(reason("Three"), {key: "WILDPATH.ACTIONBAR.Reason.Spent", name: "Ki"});
  const template = readFileSync(new URL("../templates/actor/actor-sheet.hbs", import.meta.url), "utf8");
  assert.ok(template.includes("need=item.availability.reasonData.need left=item.availability.reasonData.left"), "and the bar's tooltip below");
});

test("Legendary Resistance's counter shows its setting: When it matters by default, the creature's own", () => {
  const dragon = creature();
  dragon.system.pools.push({id: "legendary-resistance", label: "Legendary Resistance", value: 3, max: 3});
  const policy = actor => actionBarContext({actor, conditions}).resources.find(resource => resource.id === "legendary-resistance").policy.id;
  assert.equal(policy(dragon), "matters");
  assert.equal(policy({...dragon, flags: {wildpath: {commonPolicies: {"legendary-resistance": "always"}}}}), "always");
  assert.equal(actionBarContext({actor: dragon, conditions}).resources.find(resource => resource.id === "ki").policy, undefined);
});

test("each reaction on the bar shows whether it asks, is used automatically, or never", () => {
  const hero = creature();
  hero.items.push(action("Parry", "reaction"), {...action("Dodge", "reaction"), flags: {wildpath: {reactionPolicy: "ask"}}}, {...action("Riposte", "reaction"), flags: {wildpath: {reactionPolicy: "always"}}});
  const reactions = actionBarContext({actor: hero, conditions}).groups.find(group => group.id === "reaction").actions;
  assert.deepEqual(reactions.map(entry => [entry.label, entry.policy.id, entry.policy.label]), [
    ["Parry", "matters", "WILDPATH.ACTIONBAR.Policy.Matters"], ["Dodge", "ask", "WILDPATH.ACTIONBAR.Policy.Ask"], ["Riposte", "always", "WILDPATH.ACTIONBAR.Policy.Always"]]);
  assert.equal(actionBarContext({actor: hero, conditions}).groups[0].actions[0].policy, undefined, "only reactions have one");
  // A turn-end offer (a sidekick's Assist) has the same setting, whatever it costs.
  hero.items.push({...action("Assist", "bonus-action"), flags: {wildpath: {turnEndOffer: true, reactionPolicy: "never"}}});
  const bonus = actionBarContext({actor: hero, conditions}).groups.find(group => group.id === "bonus-action").actions;
  assert.deepEqual(bonus.map(entry => [entry.label, entry.policy?.id ?? null]), [["Jab", null], ["Assist", "never"]]);
});

test("odds show as a badge, a range over several targets, and one tooltip line per target", async () => {
  const {oddsView} = await import("../module/helpers/action-bar-context.mjs");
  const {d20Chance} = await import("../module/helpers/rolls.mjs");
  assert.equal(d20Chance({modifier: 5, target: 15}), 0.55, "11 faces of 20");
  assert.equal(d20Chance({modifier: 0, target: 30, natural: true}), 0.05, "a natural 20 always hits");
  assert.equal(d20Chance({modifier: 30, target: 10, natural: true}), 0.95, "a natural 1 always misses");
  assert.equal(d20Chance({modifier: 3, target: 13, naturalMinimum: 10}), 1, "a 9 or lower counts as 10");
  assert.equal(d20Chance({modifier: 0, target: 15, naturalMinimum: 10}), 0.3);
  assert.equal(d20Chance({modifier: 30, target: 10}), 1, "a save has no natural 1");
  assert.equal(d20Chance({modifier: 0, target: 11, rollMode: "advantage"}), 0.75);
  assert.equal(d20Chance({modifier: 0, target: 11, rollMode: "disadvantage"}), 0.25);

  assert.equal(oddsView([]), null);
  const attack = oddsView([{name: "Goblin", kind: "attack", chance: 0.7975, modifier: 4, defense: 14, rollMode: "advantage"}]);
  assert.equal(attack.badge, "80%");
  assert.deepEqual(attack.lines[0], {key: "WILDPATH.ODDS.Hit", mode: "WILDPATH.ODDS.Mode.advantage", ability: null,
    data: {name: "Goblin", chance: 80, modifier: "+4", defense: 14}});
  const saves = oddsView([{name: "Orc", kind: "save", chance: 0.45, modifier: -1, dc: 13, ability: "wits", rollMode: "normal"},
    {name: "Ogre", kind: "save", chance: 1, automatic: true, modifier: 0, dc: 13, ability: "wits", rollMode: "normal"}]);
  assert.equal(saves.badge, "45–100%");
  assert.deepEqual(saves.lines.map(line => [line.key, line.ability, line.data.modifier ?? null]), [
    ["WILDPATH.ODDS.Fails", "WILDPATH.ABILITIES.Wits", "-1"], ["WILDPATH.ODDS.AlwaysFails", "WILDPATH.ABILITIES.Wits", null]]);
  // One it can't fail (Trance) is a 0% chance it fails, not "always fails".
  assert.equal(oddsView([{name: "Elf", kind: "save", chance: 0, automatic: true, modifier: 0, dc: 13, ability: "wits", rollMode: "normal"}])
    .lines[0].key, "WILDPATH.ODDS.Fails");
});

test("the odds' reasons read as one line for Advantage and one for Disadvantage", async () => {
  const {oddsView, reasonLines} = await import("../module/helpers/action-bar-context.mjs");
  const i18n = {localize: key => (key === "WILDPATH.REASONS.LongRange" ? "Long range" : key), format: (key, {list}) => `${key.split(".").at(-1)}: ${list}`};
  const reasons = [{mode: "disadvantage", name: "WILDPATH.REASONS.LongRange"}, {mode: "advantage", name: "Prone"}, {mode: "advantage", name: "Reckless Attack"}];
  assert.deepEqual(reasonLines(reasons, i18n), ["advantage: Prone, Reckless Attack", "disadvantage: Long range"]);
  assert.deepEqual(reasonLines(undefined, i18n), []);
  const entry = {name: "Goblin", kind: "attack", chance: 0.5, modifier: 4, defense: 14, rollMode: "normal", reasons};
  assert.deepEqual(oddsView([entry]).lines[0].reasons, reasons, "shown even where they cancel out");
});

test("a magic item's Action is unavailable while its item is unequipped or not attuned", () => {
  const wand = {id: "wand", type: "gear", name: "Wand", system: {active: false, attunement: "required"}};
  const fireball = {id: "fireball", type: "action", name: "Wand: Fireball", flags: {wildpath: {grantedBy: "wand"}},
    system: {active: true, definition: {schemaVersion: 1, id: "action:fireball", label: "Wand: Fireball",
      costs: {allOf: [{capability: "action", amount: 1}]}}}};
  const actor = {name: "Hero", items: [wand, fireball], effects: [], system: {resources: {action: {value: 1, max: 1},
    bonus: {value: 1, max: 1}, reaction: {value: 1, max: 1}, movement: {value: 30, max: 30}}, pools: []}};
  const entry = () => actionBarContext({actor}).groups.flatMap(group => group.actions).find(action => action.id === "fireball");
  assert.deepEqual([entry().enabled, entry().disabledCode], [false, "ITEM_NOT_READY"]);
  assert.deepEqual(entry().reason, {key: "WILDPATH.ACTIONBAR.Reason.ItemNotReady", name: "Wand"});
  wand.system.active = true;
  assert.equal(entry().enabled, false, "equipped but not attuned");
  // One that says so works before attunement, or only then.
  const asks = attunement => { fireball.system.definition.attunement = attunement; return [entry().enabled, entry().reason?.key]; };
  assert.deepEqual([asks("any")[0], asks("unattuned")[0], asks("")[0]], [true, true, false]);
  wand.system.attunement = "attuned";
  assert.equal(entry().enabled, true);
  assert.deepEqual([asks("any")[0], ...asks("unattuned")], [true, false, "WILDPATH.REFUSAL.EquipUnattuned"]);
});

test("what a magic item's binding carries is ready only while a binding of its key gives its benefits (an Oathbow's Swear Oath, Q43)", async () => {
  // A template's own (Luck Blade's Wish) are its binding's grantedActions instead (enchantment-content.test.mjs).
  const packed = srdItem("oathbow-swear-oath-hewrl9312fht0000").system.definition;
  const binding = {flags: {wildpath: {enchantment: {key: "oathbow"}}}, disabled: false, isSuppressed: true};
  const longsword = {id: "longsword", type: "action", name: "Longsword", effects: [],
    system: {active: true, definition: {schemaVersion: 1, id: "action:longsword", label: "Longsword", costs: {allOf: []}}}};
  const wish = {id: "wish", type: "action", name: "Luck Blade: Wish", system: {active: true, definition: {schemaVersion: 1,
    id: "action:wish", label: "Luck Blade: Wish", costs: {allOf: [{capability: "action", amount: 1}]},
    requires: packed.requires}}};
  const actor = {name: "Hero", items: [longsword, wish], effects: [], system: {resources: {action: {value: 1, max: 1},
    bonus: {value: 1, max: 1}, reaction: {value: 1, max: 1}, movement: {value: 30, max: 30}}, pools: []}};
  const ready = () => actionBarContext({actor}).groups.flatMap(group => group.actions).find(action => action.id === "wish").enabled;
  assert.equal(ready(), false, "not bound");
  longsword.effects = [binding];
  assert.equal(ready(), false, "bound, but unattuned or its weapon unequipped");
  binding.isSuppressed = false;
  assert.equal(ready(), true);
  binding.disabled = true;
  assert.equal(ready(), false, "a disabled binding");
  binding.disabled = false;
  binding.flags.wildpath.enchantment.key = "vorpal-sword";
  assert.equal(ready(), false, "another item's binding");
});

test("an unavailable Action says what has run out", () => {
  const fireball = {id: "fb", type: "action", name: "Fireball", activationCost: {allOf: [{capability: "action", amount: 1},
    {capability: "spell-slot.3", amount: 1}]}};
  const actor = {name: "Hero", items: [fireball], effects: [], system: {resources: {action: {value: 1, max: 1}, bonus: {value: 1, max: 1},
    reaction: {value: 1, max: 1}, movement: {value: 30, max: 30}}, pools: [{id: "spell-slot.3", label: "3rd-level slot", value: 0, max: 1}]}};
  const entry = () => actionBarContext({actor}).groups.flatMap(group => group.actions).find(action => action.id === "fb");
  assert.deepEqual(entry().reason, {key: "WILDPATH.ACTIONBAR.Reason.Spent", name: "3rd-level slot"});
  actor.system.pools[0].value = 1;
  assert.equal(entry().reason, undefined, "available: no reason");
});

test("spells go by level with a button per slot they can use; magic items' Actions go together", async () => {
  const fireball = {...srdItem("fireball-phb"), id: "fireball"};
  const bolt = {...srdItem("fire-bolt-"), id: "bolt"};
  // As an Action's data model does.
  for ( const spell of [fireball, bolt] ) spell.system.getActivationCost = () => spell.system.definition.costs;
  const wand = {id: "wand", type: "gear", name: "Wand", system: {active: true, attunement: "attuned"}};
  const wandFireball = {...fireball, id: "wand-fireball", flags: {wildpath: {grantedBy: "wand"}}};
  const actor = {name: "Mage", items: [fireball, bolt, wand, wandFireball], effects: [], system: {resources: {action: {value: 1, max: 1},
    bonus: {value: 1, max: 1}, reaction: {value: 1, max: 1}, movement: {value: 30, max: 30}},
    pools: [{id: "spell-slot.3", label: "3rd-level slot", value: 1, max: 2}, {id: "spell-slot.4", label: "4th-level slot", value: 0, max: 1},
      {id: "spell-slot.5", label: "5th-level slot", value: 1, max: 1}]}};
  const groups = actionBarContext({actor}).groups;
  assert.deepEqual(groups.map(group => [group.id, group.actions.map(action => action.id)]),
    [["spell-0", ["bolt"]], ["spell-3", ["fireball"]], ["items", ["wand-fireball"]]]);
  assert.equal(groups[0].label, "WILDPATH.ACTIONBAR.Group.SpellsCantrips");
  assert.deepEqual(groups[1].actions[0].slots.map(slot => [slot.level, slot.choiceId, slot.reason]), [[3, "spell-slot", undefined],
    [4, "spell-slot", {key: "WILDPATH.ACTIONBAR.Reason.Spent", name: "4th-level slot"}], [5, "spell-slot", undefined]], "a spent 4th-level slot says so");
  // What the bar marks: the Action and the cheapest slot for the spell's own button, each slot's own for its button.
  assert.deepEqual([groups[0].actions[0].spends, groups[1].actions[0].spends, groups[1].actions[0].slots.map(slot => slot.spends)],
    ["economy.action", "economy.action spell-slot.3", ["economy.action spell-slot.3", "", "economy.action spell-slot.5"]]);
  assert.equal(groups[0].actions[0].slots, undefined, "a cantrip spends no slot");
  // What choosing a counter shows: every slot that may pay, spent or not.
  assert.deepEqual([groups[0].actions[0].costs, groups[1].actions[0].costs],
    ["economy.action", "economy.action spell-slot.3 spell-slot.4 spell-slot.5"]);
  // A free cast at its level (Spell Mastery's metadata.freeCastLevel) carries its label's data for the tooltip.
  const slot = fireball.system.definition.configuration[0];
  fireball.system.definition.configuration[0] = {...slot, cost: {anyOf: [...slot.cost.anyOf, []]}, metadata: {freeCastLevel: 3}};
  const free = actionBarContext({actor}).groups[1].actions[0].slots.find(button => !button.label.endsWith("-level slot"));
  assert.deepEqual([free?.level, free?.label, free?.labelData], [3, "WILDPATH.PROMPT.FreeAtLevel", {level: 3}]);
  fireball.system.definition.configuration[0] = slot;
  // Slot buttons only while the spell's own button is usable: none for a forbidden spell or an unequipped item's.
  wand.system.active = false;
  actor.forbiddingRule = () => ({name: "Silenced", reason: "WILDPATH.REFUSAL.Forbidden"});
  const barred = actionBarContext({actor}).groups.flatMap(group => group.actions);
  assert.deepEqual(barred.filter(action => action.id !== "bolt").map(action => [action.id, action.enabled, action.slots]),
    [["fireball", false, undefined], ["wand-fireball", false, undefined]]);
});

test("a slot too low for what its spell summons is told apart from one that is spent; neither is offered", async () => {
  const {discoverActionConfigurationChoices} = await import("../module/helpers/action-configuration.mjs");
  const actorSystem = {...creature().system, pools: [[2, 1], [3, 0], [4, 1], [5, 0]].map(([slot, value]) => ({id: `spell-slot.${slot}`, value, max: (slot === 5) ? 0 : 1}))};
  const [{options, payment}] = discoverActionConfigurationChoices({definition: srdItem("find-steed-summon-flying-steed").system.definition, actorSystem})
    .requests.filter(request => request.type === "resource");
  const slots = entries => entries.map(({resources, metadata, failure}) => [resources[0].resourceId, metadata.castingLevel, failure?.code]);
  assert.deepEqual([slots(options), slots(payment.unpayable)], [[["spell-slot.4", 4, undefined]],
    [["spell-slot.2", 2, "SUMMONS_NOTHING"], ["spell-slot.3", 3, "INSUFFICIENT_RESOURCE"]]], "nor a level it has no slots of");
  const template = readFileSync(new URL("../templates/hud/action-bar.hbs", import.meta.url), "utf8");
  assert.match(template, /\{\{#if slot\.reason\}\}aria-disabled="true"/u);
});

test("clicking a greyed slot shows why and casts nothing", async t => {
  barGlobals(t, {});
  const opened = [], used = [];
  globalThis.game = {tooltip: {activate: element => opened.push(element)}};
  const {WildPathActionBar} = await import("../module/applications/action-bar.mjs?slots");
  const bar = new WildPathActionBar();
  bar.actor = {uuid: "Actor.hero", items: {get: () => ({use: async options => used.push(options)})}};
  const slot = disabled => ({dataset: {itemId: "a", choiceId: "spell-slot", optionId: "o"}, getAttribute: () => disabled});
  await WildPathActionBar.DEFAULT_OPTIONS.actions.useSlot.call(bar, {}, slot("true"));
  assert.deepEqual([opened.length, used.length], [1, 0]);
  await WildPathActionBar.DEFAULT_OPTIONS.actions.useSlot.call(bar, {}, slot(null));
  assert.deepEqual([opened.length, used.length], [1, 1]);
});

test("a Ritual's slot button is named as one, unless its creature casts it free anyway (Spell Mastery)", async () => {
  const detect = {...srdItem("detect-magic-"), id: "detect"};
  detect.system.getActivationCost = () => detect.system.definition.costs;
  const actor = {name: "Mage", items: [detect], effects: [], flags: {}, system: {resources: {action: {value: 1, max: 1}, bonus: {value: 1, max: 1},
    reaction: {value: 1, max: 1}, movement: {value: 30, max: 30}}, pools: [{id: "spell-slot.1", label: "1st-level slot", value: 1, max: 2}]}};
  detect.actor = actor;
  const buttons = () => actionBarContext({actor}).groups[0].actions[0].slots.map(slot => [slot.name, slot.level, slot.label, slot.labelData]);
  assert.deepEqual(buttons(), [["WILDPATH.PROMPT.Ritual", 1, "WILDPATH.PROMPT.RitualAtLevel", {level: 1}],
    [undefined, 1, "1st-level slot", undefined]]);
  actor.items.push({id: "mastery", type: "feature", name: "Mastery", system: {active: true},
    flags: {wildpath: {spellChoice: {flag: "mastered", levels: [1]}}}});
  detect.flags.wildpath.mastered = true;
  assert.deepEqual(buttons()[0], [undefined, 1, "WILDPATH.PROMPT.FreeAtLevel", {level: 1}]);
  delete detect.flags.wildpath.mastered;
  actor.items.push({id: "free", type: "feature", name: "Free", system: {active: true}, flags: {wildpath: {castOption: {slot: true}}}});
  assert.deepEqual(buttons()[0], [undefined, 1, "WILDPATH.PROMPT.FreeAtLevel", {level: 1}], "a feature's own free cast");
});

test("a spell's bar level is its metadata.spellLevel, else its spell-slot choice's lowest, else 0", async () => {
  const contingency = {...srdItem("contingency-"), id: "contingency"};
  const fireball = srdItem("fireball-phb");
  const without = (item, id, change) => {
    const definition = structuredClone(item.system.definition);
    delete definition.metadata.spellLevel;
    change?.(definition);
    return {...item, id, system: {...item.system, definition}};
  };
  // Slotless, as a creature's innate cast or a follow-up carries it.
  const slotless = without(fireball, "slotless", definition => { definition.configuration = []; definition.metadata.spellLevel = 2; });
  const items = [contingency, slotless,
    without(contingency, "no-metadata"), // its spell-slot choice (6..9), not its stored spell's slot (1..9)
    without(fireball, "bare", definition => { definition.configuration = []; })];
  const actor = {name: "Mage", items, effects: [], system: {resources: {action: {value: 1, max: 1}, bonus: {value: 1, max: 1},
    reaction: {value: 1, max: 1}, movement: {value: 30, max: 30}}, pools: []}};
  const placed = Object.fromEntries(actionBarContext({actor}).groups.flatMap(group => group.actions.map(action => [action.id, group.id])));
  assert.deepEqual(placed, {contingency: "spell-6", slotless: "spell-2", "no-metadata": "spell-6", bare: "spell-0"});
});

test("Steady Aim (SRD) is greyed once its creature has moved this turn (`requires`)", async () => {
  const aim = srdItem("steady-aim-phbrgeSteadyAim0");
  const actor = {name: "Rogue", items: [{id: "aim", type: "action", name: aim.name, system: aim.system}], effects: [],
    system: {resources: {action: {value: 1, max: 1}, bonus: {value: 1, max: 1}, reaction: {value: 1, max: 1},
      movement: {value: 30, max: 30, spent: 0}}, pools: []}};
  const entry = () => actionBarContext({actor}).groups.flatMap(group => group.actions).find(action => action.id === "aim");
  assert.equal(entry().enabled, true);
  actor.system.resources.movement = {value: 25, max: 30, spent: 5};
  assert.deepEqual([entry().enabled, entry().disabledCode, entry().reason.key], [false, "REQUIRES_NOT_MET", "WILDPATH.ACTIONBAR.Reason.NotMoved"]);
  delete aim.system.definition.metadata.requiresReason;
  assert.equal(entry().reason.key, "WILDPATH.ACTIONBAR.Reason.Requires", "one that names no reason keeps the general text");
});

test("an Action requiring where its creature stands (not in Bright Light) reads the place its caller gives", () => {
  const actor = {name: "Shadow", items: [{id: "stealth", type: "action", name: "Shadow Stealth", system: {definition: {schemaVersion: 1,
    id: "stealth", label: "Shadow Stealth", costs: {allOf: [{capability: "bonus-action", amount: 1}]}, range: {type: "self"}, targeting: {type: "self"},
    requires: {not: {equals: {path: "inBrightLight", value: true}}}}}}], effects: [],
  system: {resources: {action: {value: 1, max: 1}, bonus: {value: 1, max: 1}, reaction: {value: 1, max: 1}}, pools: []}};
  const entry = place => actionBarContext({actor, place}).groups.flatMap(group => group.actions).find(action => action.id === "stealth");
  assert.deepEqual([entry({inBrightLight: true}).enabled, entry({inBrightLight: true}).disabledCode], [false, "REQUIRES_NOT_MET"]);
  assert.equal(entry({}).enabled, true, "in dim light, darkness, or with no Token");
});

test("an Action requiring an eligible creature in its range asks its caller of its own definition (Sway Rats, Q18.6)", () => {
  const definition = {schemaVersion: 1, id: "sway", label: "Sway Rats", costs: {allOf: []}, range: {type: "ranged", normal: {value: 30, unit: "ft"}},
    targeting: {type: "single", required: true, count: 1}, requires: {equals: {path: "eligibleTargetInRange", value: true}}};
  const actor = {name: "Piper", items: [{id: "sway", type: "action", name: "Sway Rats", system: {definition}}], effects: [],
    system: {resources: {action: {value: 1, max: 1}, bonus: {value: 1, max: 1}, reaction: {value: 1, max: 1}}, pools: []}};
  const asked = [];
  const entry = found => actionBarContext({actor, targetInRange: given => { asked.push(given.id); return found; }})
    .groups.flatMap(group => group.actions).find(action => action.id === "sway");
  assert.equal(entry(true).enabled, true, "a swarm it may sway in range");
  assert.equal(entry(false).enabled, false, "none");
  assert.ok(asked.length && asked.every(id => id === "sway"), "asked of its own definition");
  assert.equal(actionBarContext({actor}).groups.flatMap(group => group.actions).find(action => action.id === "sway").enabled, false,
    "with no Token to look from, none");
});

test("Reckless Attack (SRD) is greyed once its creature has made an attack roll this combat turn", async t => {
  const reckless = srdItem("reckless-attack-18a07pfv69929000");
  setGlobals(t, {game: {combat: {id: "c", round: 2, turn: 1, started: true}}});
  const actor = {name: "Barbarian", flags: {}, items: [{id: "reckless", type: "action", name: reckless.name, system: reckless.system}],
    effects: [], system: {resources: {action: {value: 1, max: 1}, bonus: {value: 1, max: 1}, reaction: {value: 1, max: 1},
      movement: {value: 30, max: 30, spent: 0}}, pools: []}};
  const entry = () => actionBarContext({actor}).groups.flatMap(group => group.actions).find(action => action.id === "reckless");
  actor.flags = {wildpath: {attackTurn: "c:2:0"}};
  assert.equal(entry().enabled, true, "an attack on an earlier turn doesn't count");
  actor.flags = {wildpath: {attackTurn: "c:2:1"}};
  assert.deepEqual([entry().enabled, entry().disabledCode], [false, "REQUIRES_NOT_MET"], "it already attacked this turn");
});

test("an Action's unavailability is the reason its bar button gives: spent, forbidden, a common action's, or none", async () => {
  const {actionUnavailableReason} = await import("../module/helpers/action-bar-context.mjs");
  const hero = creature();
  const strike = hero.items[0];
  assert.equal(actionUnavailableReason({actor: hero, action: strike}), null, "an Action it can pay for is available");
  assert.equal(actionUnavailableReason({actor: hero, action: {id: "cloak"}}), null, "what the bar does not show is left to the authority");
  assert.deepEqual(actionUnavailableReason({actor: creature({action: 0}), action: strike}),
    {key: "WILDPATH.ACTIONBAR.Reason.Spent", name: "WILDPATH.RESOURCES.Action"});
  // What it requires of where its Token stands is read there, both ways.
  const bask = {...action("Bask", "action"), system: {...action("Bask", "action").system, definition: {requires: {equals: {path: "inSunlight", value: true}}}}};
  const basking = place => actionUnavailableReason({actor: {...creature(), items: [bask]}, action: bask, place})?.key ?? null;
  assert.deepEqual([basking({inSunlight: true}), basking({inSunlight: false})], [null, "WILDPATH.ACTIONBAR.Reason.NeedsSunlight"]);
  // The light is named only where it is the part that fails.
  const lurk = {...bask, name: "Lurk", system: {...bask.system, definition: {requires: {all: [{equals: {path: "obscured", value: "heavily"}},
    {not: {equals: {path: "inBrightLight", value: true}}}]}}}};
  const lurking = place => actionUnavailableReason({actor: {...creature(), items: [lurk]}, action: lurk, place})?.key ?? null;
  assert.deepEqual([lurking({obscured: "heavily", inBrightLight: false}), lurking({obscured: "heavily", inBrightLight: true}), lurking({inBrightLight: false})],
    [null, "WILDPATH.ACTIONBAR.Reason.BrightLight", "WILDPATH.ACTIONBAR.Reason.Requires"]);
  const transformed = {...hero, forbiddingRule: () => ({reason: "WILDPATH.REFUSAL.Transformed", name: "Polymorph"})};
  assert.deepEqual(actionUnavailableReason({actor: transformed, action: strike}),
    {key: "WILDPATH.REFUSAL.Transformed", name: "Hero", by: "Polymorph"});
  // A common action is no Item of the creature's: it is checked as the bar's common group checks it.
  assert.equal(actionUnavailableReason({actor: creature({action: 0}), action: action("common-dash", "action")}).key,
    "WILDPATH.ACTIONBAR.Reason.Spent");
});

test("a Bonus Action an Action could pay instead names both spent resources as alternatives, in the game's language", t => {
  const hero = {...creature({action: 0}), system: {...creature().system, resources: {...creature().system.resources,
    action: {value: 0, max: 1}, bonus: {value: 0, max: 1}}}};
  const jab = () => actionBarContext({actor: hero}).groups.flatMap(group => group.actions).find(entry => entry.id === "Jab").reason;
  assert.deepEqual(jab(), {key: "WILDPATH.ACTIONBAR.Reason.Spent", name: "WILDPATH.RESOURCES.BonusAction or WILDPATH.RESOURCES.Action"});
  setGlobals(t, {game: {i18n: {lang: "fr"}}});
  assert.equal(jab().name, "WILDPATH.RESOURCES.BonusAction ou WILDPATH.RESOURCES.Action");
});

test("an Action nothing on its creature can pay says so: the choice it lacks by name (no spell slot of any level), else its cost", async () => {
  const {actionUnavailableReason} = await import("../module/helpers/action-bar-context.mjs");
  const fireball = {...srdItem("fireball-phb"), id: "fireball"};
  const caster = pools => ({name: "Fighter", items: [fireball], effects: [], system: {resources: {action: {value: 1, max: 1},
    bonus: {value: 1, max: 1}, reaction: {value: 1, max: 1}, movement: {value: 30, max: 30}}, pools}});
  assert.deepEqual(actionUnavailableReason({actor: caster([]), action: fireball}),
    {key: "WILDPATH.ACTIONBAR.Reason.NoResource", name: "Spell slot"}, "no spell slot of any level");
  const built = {...fireball, id: "built", system: {...fireball.system, definition: {...fireball.system.definition,
    configuration: fireball.system.definition.configuration.map(choice => ((choice.type === "resource")
      ? {...choice, label: "WILDPATH.BUILDER.SpellSlot"} : choice))}}};
  assert.deepEqual(actionUnavailableReason({actor: {...caster([]), items: [built]}, action: built, localize: key => ({"WILDPATH.BUILDER.SpellSlot": "Spell slot"})[key] ?? key}),
    {key: "WILDPATH.ACTIONBAR.Reason.NoResource", name: "Spell slot"}, "an Action Builder spell's choice label is a lang key, given in words");
  assert.deepEqual(actionUnavailableReason({actor: caster([{id: "spell-slot.3", label: "3rd-level slot", value: 0, max: 1}]),
    action: fireball}), {key: "WILDPATH.ACTIONBAR.Reason.Spent", name: "3rd-level slot"}, "a slot it has but spent says so first");
  const surge = {...action("Surge", "action"), system: {getActivationCost: () => ({allOf: [{capability: "action", amount: 1},
    {capability: "focus-point", amount: 1}]})}};
  assert.deepEqual(actionUnavailableReason({actor: {...creature(), items: [surge]}, action: surge}),
    {key: "WILDPATH.ACTIONBAR.Reason.CantPay", name: ""}, "a cost no resource of its own pays");
});

/** Foundry as Item#use reads it: `declared` lists what goes to the authority, `warnings` what the user is told. */
async function itemUse(t, {i18n={localize: key => key, format: key => key}, warn}={}) {
  restoreGlobals(t, "Item", "game", "ui");
  globalThis.Item = class { constructor(data) { Object.assign(this, data); } };
  const declared = [], warnings = [];
  globalThis.game = {wildpath: {executeActionIntent: async intent => { declared.push(intent); return {ok: true}; }}, i18n};
  globalThis.ui = {notifications: {warn: warn ?? (message => warnings.push(message))}};
  return {WildPathItem: (await import("../module/documents/item.mjs")).default, declared, warnings};
}

test("Item#use refuses an Action it can't pay for or is forbidden before any choice or area is asked", async t => {
  const {WildPathItem, declared, warnings} = await itemUse(t, {i18n: {localize: key => `<${key}>`, format: (key, data) => `${key}${JSON.stringify(data)}`}});
  const use = async actor => {
    // It would ask a choice first (a dialog this test has no Foundry for): only the early refusal keeps it from asking.
    const item = new WildPathItem({...action("Strike", "action"), uuid: "Actor.a.Item.Strike", actor});
    item.system.definition = {configuration: [{id: "slot", options: [{id: "x"}]}]};
    actor.items = [item];
    return item.use();
  };
  assert.equal(await use(creature({action: 0})), false);
  assert.match(warnings.pop(), /^WILDPATH\.ITEM\.Unavailable.*WILDPATH\.ACTIONBAR\.Reason\.Spent.*<WILDPATH\.RESOURCES\.Action>/);
  assert.equal(await use({...creature(), forbiddingRule: () => ({reason: "WILDPATH.REFUSAL.Transformed", name: "Polymorph"})}), false);
  assert.match(warnings.pop(), /^WILDPATH\.ITEM\.Unavailable.*WILDPATH\.REFUSAL\.Transformed/);
  assert.deepEqual(declared, [], "nothing is declared to the authority");
});

test("Item#use sends Knock out along with a melee attack, or an Action using others, only", async t => {
  const {WildPathItem, declared} = await itemUse(t, {warn: message => assert.fail(message)});
  globalThis.game.user = {targets: new Set([{document: {id: "foe", actor: {id: "foe", uuid: "Actor.foe"}}, setTarget() {}}])};
  const use = async (type, options, uses=null) => {
    const actor = creature();
    const item = new WildPathItem({...action("Strike", "action"), uuid: "Actor.a.Item.Strike", actor});
    item.system.definition = {schemaVersion: 1, id: "action:strike", label: "Strike", costs: {allOf: []}, targeting: {type: "single", required: true, count: 1},
      range: {type: "reach", distance: {value: 5, unit: "ft"}}, ...(uses ? {uses} : {attack: {type, statistic: "weapon", defenseKey: "ac"}})};
    actor.items = [item];
    await item.use(options);
    return declared.pop().knockOut;
  };
  assert.deepEqual([await use("melee", {knockOut: true}), await use("ranged", {knockOut: true}), await use("melee")], [true, undefined, undefined]);
  assert.equal(await use(null, {knockOut: true}, [{action: "action:rapier", target: "pick"}]), true, "True Strike's weapon attack");
});

test("Item#use with nobody targeted asks before it attacks; an Action that rolls nothing for its target is sent as it is", async t => {
  restoreGlobals(t, "foundry");
  const {WildPathItem, declared} = await itemUse(t, {warn: message => assert.fail(message)});
  const asked = [];
  let answer = null;
  globalThis.foundry = {utils: {escapeHTML: text => text}, applications: {api: {DialogV2: {wait: async options => {
    asked.push(options.buttons.map(button => button.action));
    return answer;
  }}}}};
  const use = async (given, parts) => {
    answer = given;
    const actor = creature();
    const item = new WildPathItem({...action("Strike", "action"), uuid: "Actor.a.Item.Strike", actor});
    item.system.definition = {schemaVersion: 1, id: "action:strike", label: "Strike", costs: {allOf: []}, targeting: {type: "single", required: true, count: 1},
      range: {type: "reach", distance: {value: 5, unit: "ft"}}, ...parts};
    actor.items = [item];
    return [await item.use(), declared.splice(0).map(intent => intent.untargeted), asked.splice(0)];
  };
  const attack = {attack: {type: "melee", statistic: "weapon", defenseKey: "ac"}};
  const healing = {healing: [{id: "cure", expression: {type: "dice", number: 1, faces: 8}}]};
  const buttons = ["roll", "unseen", "cancel"];
  assert.deepEqual(await use(true, attack), [true, [true], [buttons]]);
  assert.deepEqual(await use("unseen", attack), [true, ["unseen"], [buttons]]);
  assert.deepEqual(await use("cancel", attack), [false, [], [buttons]], "nothing is sent");
  assert.deepEqual(await use(null, attack), [false, [], [buttons]], "nor when it is closed");
  assert.deepEqual(await use(true, healing), [true, [true], [["roll", "cancel"]]]);
  assert.deepEqual(await use(true, {}), [true, [undefined], []]);
});

test("Item#use asks for a selected Token when its Actor has several, before any choice or area is asked", async t => {
  restoreGlobals(t, "canvas");
  const {WildPathItem, declared, warnings} = await itemUse(t);
  const use = async ({definition, selected=[], count=2}) => {
    const actor = creature();
    const tokens = Array.from({length: count}, (_, i) => ({id: `t${i}`, actor, actorLink: true, object: {controlled: selected.includes(i)}}));
    actor.getActiveTokens = () => tokens;
    globalThis.canvas = {tokens: {controlled: tokens.filter(token => token.object.controlled).map(document => ({actor, document}))}};
    const item = new WildPathItem({...action("Burst", "action"), uuid: "Actor.a.Item.Burst", actor});
    item.system.definition = definition;
    actor.items = [item];
    return {result: await item.use(), warned: warnings.splice(0), sources: declared.splice(0).map(intent => intent.source.tokenId)};
  };
  const area = {schemaVersion: 1, id: "action:burst", label: "Burst", costs: {allOf: []}, targeting: {type: "area"},
    area: {shape: "radial", size: {value: 5, unit: "ft"}}};
  const asked = {result: false, warned: ["WILDPATH.REFUSAL.SeveralTokens"], sources: []};
  assert.deepEqual(await use({definition: area}), asked);
  assert.deepEqual(await use({definition: area, selected: [0, 1]}), asked, "two selected are as ambiguous as none");
  assert.deepEqual(await use({definition: {configuration: [{id: "slot", options: [{id: "x"}]}]}}), asked, "before its choice");
  // This canvas is not ready, so an area that is let through stops at its own message.
  assert.deepEqual((await use({definition: area, selected: [1]})).warned, ["WILDPATH.AREA.NoToken"]);
  assert.deepEqual((await use({definition: area, count: 1})).warned, ["WILDPATH.AREA.NoToken"], "an only Token needs no selecting");
  assert.deepEqual(await use({definition: {}, selected: [1]}), {result: true, warned: [], sources: ["t1"]});
  assert.deepEqual(await use({definition: {}, count: 0}), {result: true, warned: [], sources: [null]}, "no Token at all: a potion can still be drunk");
});

test("Item#use, with no GM connected, refuses a teleport before its landing spot is asked", async t => {
  restoreGlobals(t, "Item", "game", "ui", "canvas", "fromUuid");
  globalThis.Item = class { constructor(data) { Object.assign(this, data); } };
  const {default: WildPathItem} = await import("../module/documents/item.mjs");
  const warnings = [];
  const player = {id: "player-a", isGM: false};
  globalThis.game = {user: player, users: Object.assign([player], {activeGM: null}), i18n: {localize: key => key, format: key => key},
    wildpath: {executeActionIntent: async () => assert.fail("not declared")}};
  globalThis.ui = {notifications: {warn: message => warnings.push(message)}};
  globalThis.canvas = {ready: false};
  const actor = Object.assign(creature(), {uuid: "Actor.a", testUserPermission: user => user === player});
  const item = new WildPathItem({...action("Misty Step", "action"), uuid: "Actor.a.Item.Misty", actor});
  item.system.definition = {schemaVersion: 1, id: "action:misty-step", label: "Misty Step", costs: {allOf: []}, range: {type: "self"},
    targeting: {type: "self"}, teleport: {distance: 30}};
  actor.items = [item];
  globalThis.fromUuid = async uuid => [actor, item].find(document => document.uuid === uuid) ?? null;
  assert.equal(await item.use(), false);
  assert.deepEqual(warnings.splice(0), ["WILDPATH.REFUSAL.NeedsGM"]);
  // With one connected it goes on to its landing spot (this canvas is not ready).
  globalThis.game.users.activeGM = {id: "gm-a", isGM: true};
  assert.equal(await item.use(), false);
  assert.deepEqual(warnings, ["WILDPATH.TELEPORT.NoToken"]);
});

test("Item#use asks its Token's Scene for an eligible creature in range, as the bar does (Sway Rats, Q18.6)", async t => {
  const {WildPathItem, warnings} = await itemUse(t, {i18n: {localize: key => key, format: (key, data) => `${key}${JSON.stringify(data)}`}});
  const use = async others => {
    const actor = creature();
    const scene = {tokens: []};
    actor.token = {id: "piper", actor, parent: scene};
    scene.tokens.push(actor.token, ...others.map(id => ({id, actor: {name: id}, parent: scene})));
    // No range: any distance on its Scene (the swarm's own eligibility is foundry-action-runtime's test).
    const item = new WildPathItem({...action("Sway Rats", "action"), uuid: "Actor.a.Item.Sway", actor});
    item.system.definition = {requires: {equals: {path: "eligibleTargetInRange", value: true}}};
    actor.items = [item];
    await item.use().catch(() => null);
    return warnings.splice(0).filter(message => message.startsWith("WILDPATH.ITEM.Unavailable"));
  };
  assert.equal((await use([])).length, 1, "no other creature on its Scene: refused");
  assert.deepEqual(await use(["swarm"]), [], "one there: not refused before it is declared");
});

test("a Token's light change on the viewed Scene refreshes the bar (Shadow Stealth's light), as a move, a wall, a Region or a foe's death does (Hide's cover)", async t => {
  restoreGlobals(t, "foundry", "game", "canvas", "Hooks");
  const renders = [];
  const closed = [];
  globalThis.foundry = {applications: {api: {HandlebarsApplicationMixin: base => base,
    ApplicationV2: class { rendered = false; async render() { renders.push(1); this.rendered = true; } async close(options) { closed.push(options); } }}}};
  const handlers = {};
  globalThis.Hooks = {on: (name, fn) => { (handlers[name] ??= []).push(fn); }};
  const hero = {uuid: "Actor.hero", isOwner: true};
  const scene = {id: "viewed"};
  globalThis.canvas = {scene, tokens: {controlled: [{actor: hero, document: {id: "t1", actor: hero}}]}};
  globalThis.game = {user: {targets: []}};
  const {registerActionBar} = await import("../module/applications/action-bar.mjs");
  t.mock.timers.enable({apis: ["setTimeout"]});
  const settle = async (ms=80) => { t.mock.timers.tick(ms); };
  registerActionBar();
  await settle();
  const rendersAfter = async (token, changes, hook="updateToken", ms=80) => {
    const before = renders.length;
    for ( const fn of handlers[hook] ) fn(token, changes);
    await settle(ms);
    return renders.length - before;
  };
  // An Action's cost, its damage to the target and its effects are saved one after another: one redraw once they pause.
  const own = {uuid: "Actor.hero"};
  assert.equal(await rendersAfter(own, {system: {economy: {}}}, "updateActor", 150), 0, "its cost waits for the rest");
  assert.equal(await rendersAfter({parent: own}, {}, "createActiveEffect", 150), 0, "so does its effect");
  assert.equal(await rendersAfter({parent: own}, {}, "updateItem", 300), 1, "together they redraw once");
  assert.equal(await rendersAfter({parent: {parent: own}}, {}, "updateActiveEffect", 300), 1, "attuning to a binding on its weapon");
  const torch = {actor: {}, parent: scene, light: {dim: 40, bright: 20}};
  const unlit = {actor: {}, parent: scene, light: {dim: 0, bright: 0}};
  assert.equal(await rendersAfter(torch, {hidden: true}), 1, "a lit Token hidden");
  // An unlit one too now: a foe hidden, created or deleted changes Hide's cover from its foes (Q118 (b) default).
  assert.equal(await rendersAfter(unlit, {hidden: true}), 1, "an unlit Token hidden");
  assert.equal(await rendersAfter(torch, {}, "createToken"), 1, "a lit Token created");
  assert.equal(await rendersAfter(torch, {}, "deleteToken"), 1, "a lit Token deleted");
  assert.equal(await rendersAfter(unlit, {}, "deleteToken"), 1, "an unlit Token deleted");
  assert.equal(await rendersAfter(unlit, {x: 300}, "updateToken", 300), 1, "a foe's move with no target (Hide's cover from it)");
  // A walk saved step by step: one redraw once it pauses, and never later for a change that came with it.
  assert.equal(await rendersAfter(unlit, {x: 400}), 0, "a step waits for the walk");
  assert.equal(await rendersAfter(unlit, {x: 500}, "updateToken", 300), 1, "its steps together redraw once");
  handlers.updateToken.forEach(fn => fn(torch, {hidden: false}));
  assert.equal(await rendersAfter(unlit, {x: 600}), 1, "a step does not put off a redraw already waiting");
  handlers.updateToken.forEach(fn => fn(unlit, {x: 700}));
  assert.equal(await rendersAfter(torch, {hidden: true}), 1, "nor does it wait with a step");
  assert.equal(await rendersAfter({actor: {}, parent: {id: "other"}}, {x: 300}), 0, "a move on another Scene");
  assert.equal(await rendersAfter({}, {}, "createWall"), 1, "a wall built");
  assert.equal(await rendersAfter({}, {}, "deleteRegion"), 1, "a Region (a lasting area, a GM tag) removed");
  assert.equal(await rendersAfter({statuses: new Set(["dead"]), parent: {uuid: "Actor.foe"}}, {}, "createActiveEffect", 300), 1, "a foe dying");
  assert.equal(await rendersAfter({statuses: new Set(["prone"]), parent: {uuid: "Actor.foe"}}, {}, "createActiveEffect"), 0,
    "another creature's other effect");
  assert.equal(await rendersAfter({...torch, parent: {id: "other"}}, {}, "createToken"), 0, "a lit Token on another Scene");
  const summoned = controller => ({actor: {system: {companion: {controllers: [controller]}}}, parent: scene});
  assert.equal(await rendersAfter(summoned("Actor.hero"), {}, "createToken"), 1, "a creature it controls arriving (its paid Actions)");
  assert.equal(await rendersAfter(summoned("Actor.hero"), {}, "deleteToken"), 1, "a creature it controls leaving");
  // Another's summon refreshes it too: any Token appearing on its Scene may change Hide's cover (Q118 (b) default).
  assert.equal(await rendersAfter(summoned("Actor.other"), {}, "createToken"), 1, "another's summon");
  // A new summon's controllers (and a Player's ownership of it) are set after its Token, on its Actor; so is a hand-over.
  assert.equal(await rendersAfter({uuid: "Actor.wolf"}, {system: {companion: {controllers: ["Actor.hero"]}}}, "updateActor", 300), 1,
    "a creature's controllers set");
  assert.equal(await rendersAfter({uuid: "Actor.boat"}, {system: {aboard: [{actorUuid: "Actor.hero", role: "crew"}]}}, "updateActor", 300), 1,
    "boarding a vehicle, changing role on it or leaving it");
  assert.equal(await rendersAfter({uuid: "Actor.wolf"}, {system: {attributes: {}}}, "updateActor"), 0, "another creature's other change");
  const dark = {light: {bright: 0, dim: 0}};
  assert.equal(await rendersAfter({actor: hero, parent: scene}, dark), 1, "its own torch put out where it stands");
  assert.equal(await rendersAfter({actor: {}, parent: scene}, dark), 1, "another Token's light on its Scene");
  assert.equal(await rendersAfter({actor: {}, parent: {id: "other"}}, dark), 0, "a light on another Scene");
  assert.equal(await rendersAfter({actor: {}, parent: scene}, {name: "Torchbearer"}), 0, "another Token's other changes");
  assert.equal(await rendersAfter({actor: hero, parent: scene}, {x: 100}, "updateToken", 300), 1, "its own move, as before");
  // The running turn is read by `requires` (ownTurn) though no Actor changes as it moves on (wave E E4).
  assert.equal(await rendersAfter(3600, 3600, "updateWorldTime"), 1, "the time of day (timeOfDay)");
  assert.equal(await rendersAfter({}, {turn: 1}, "updateCombat"), 1, "the turn moving on");
  assert.equal(await rendersAfter({}, {round: 2, turn: 0}, "updateCombat"), 1, "a new round");
  assert.equal(await rendersAfter({}, {started: true}, "updateCombat"), 1, "the combat starting");
  assert.equal(await rendersAfter({}, {}, "deleteCombat"), 1, "the combat ending");
  assert.equal(await rendersAfter({}, {flags: {}}, "updateCombat"), 0, "a combat's other change");
  globalThis.canvas.tokens.controlled = [];
  await rendersAfter({}, {}, "controlToken");
  assert.deepEqual(closed, [{animate: false}], "let go or deleted, its bar goes at once");
});

test("a common action's own `requires` greys it out on the bar as the authority refuses it: Hide out of cover (Q118 (b) default)", async () => {
  const {commonAction} = await import("../module/helpers/common-actions.mjs");
  const hero = creature();
  const hide = commonAction(hero, "hide");
  const entry = place => actionBarContext({actor: hero, common: [hide], place}).groups.find(group => group.id === "common").actions[0];
  assert.deepEqual([entry({coverFromFoes: "half"}).enabled, entry({coverFromFoes: "half"}).disabledCode], [false, "REQUIRES_NOT_MET"]);
  assert.equal(entry({coverFromFoes: "half"}).reason.key, "WILDPATH.ACTIONBAR.Reason.HidingPlace", "and says what it needs");
  assert.deepEqual([entry({coverFromFoes: "threeQuarters"}).enabled, entry({coverFromFoes: "none", obscured: "heavily"}).enabled,
    entry({}).enabled], [true, true, true], "behind Three-Quarters Cover, Heavily Obscured, or with no foe or Token");
});

/** What the bar's module needs of Foundry, with no Token controlled or listed. */
function barGlobals(t, {ApplicationV2=class { rendered = false; async render() {} async close() {} }, escapeHTML=text => text, conditions={}}={}) {
  restoreGlobals(t, "foundry", "game", "canvas", "Hooks", "CONFIG", "document", "window");
  globalThis.foundry = {utils: {escapeHTML}, applications: {api: {HandlebarsApplicationMixin: base => base, ApplicationV2}}};
  globalThis.Hooks = {on: () => {}};
  globalThis.CONFIG = {WILDPATH: {CONDITIONS: conditions}};
  globalThis.game = {user: {targets: []}, i18n: {localize: key => key, format: key => key}};
}

/** The bar's own listeners, by type. */
async function listening(bar) {
  const on = {};
  bar.element = {addEventListener: (type, listener) => { (on[type] ??= []).push(listener); }, querySelector: () => null, querySelectorAll: () => [], setAttribute() {}};
  Object.getPrototypeOf(bar.constructor.prototype)._onFirstRender ??= async () => {};
  await bar._onFirstRender({}, {});
  return on;
}

test("a controller's bar lists the Actions its summons take at its cost; a summon's own bar leaves them out (Q99 (h))", async t => {
  barGlobals(t);
  const paidMove = {id: "move", type: "action", name: "Move", system: {getActivationCost: () => ({allOf: []}),
    definition: {costs: {allOf: []}, controllerCosts: {allOf: [{capability: "bonus-action", amount: 1}]}}}};
  const look = {id: "look", type: "action", name: "Look", system: {getActivationCost: () => ({allOf: [{capability: "action", amount: 1}]}),
    definition: {costs: {allOf: [{capability: "action", amount: 1}]}, controllerCosts: {}}}};
  const resources = left => ({resources: {movement: {value: 30, max: 30}, reaction: {value: 1, max: 1}, bonus: {value: left, max: 1},
    action: {value: left, max: 1}}});
  const caster = {uuid: "Actor.caster", name: "Caster", isOwner: true, items: withGet([]), effects: [], system: resources(1)};
  const controlled = (controllers, left) => ({...resources(left), companion: {kind: "summon", controllers}});
  const eye = {uuid: "Scene.s.Token.eye.Actor.eye", name: "Arcane Eye", isOwner: true, items: withGet([paidMove, look]), effects: [],
    system: controlled(["Actor.caster"], 1)};
  const other = {...eye, uuid: "Scene.s.Token.o.Actor.o", name: "Another's Eye", system: controlled(["Actor.someone"], 1)};
  const eyeToken = {document: {id: "eye"}, actor: eye};
  globalThis.canvas = {tokens: {controlled: [], placeables: [eyeToken, {document: {id: "o"}, actor: other}]}};
  const {WildPathActionBar} = await import("../module/applications/action-bar.mjs");
  const bar = new WildPathActionBar();
  bar.actor = caster;
  const summonGroup = context => context.groups.find(group => group.id === `companion-${eye.uuid}`);
  const group = summonGroup(await bar._prepareContext());
  assert.deepEqual([group.label, group.actorUuid, group.actions.map(action => [action.id, action.enabled])],
    ["Arcane Eye", eye.uuid, [["move", true]]], "its Move, not its own Look, nor another caster's eye");
  assert.equal(group.actions[0].spends, "economy.bonus-action", "it marks its controller's counter, which pays");
  // Its button uses the eye's Move with the caster paying.
  const used = [];
  paidMove.use = async options => { used.push(options); };
  const button = {getAttribute: () => null, closest: selector => ({dataset: (selector === "[data-item-id]") ? {itemId: "move"} : {actorUuid: eye.uuid}})};
  await WildPathActionBar.DEFAULT_OPTIONS.actions.use.call(bar, {}, button);
  assert.deepEqual(used, [{controllerRef: "Actor.caster", aim: true}]);
  // Shared control: a friend the caster adds as a controller has the group too; a controller removed loses it.
  const friend = {...caster, uuid: "Actor.friend", name: "Friend"};
  eye.system.companion.controllers = ["Actor.caster", "Actor.friend"];
  bar.actor = friend;
  assert.ok(summonGroup(await bar._prepareContext()), "a co-controller's bar lists it");
  eye.system.companion.controllers = ["Actor.friend"];
  bar.actor = caster;
  assert.equal(summonGroup(await bar._prepareContext()), undefined, "a caster no longer controlling it does not");
  eye.system.companion.controllers = ["Actor.caster"];
  caster.system = resources(0);
  assert.deepEqual(summonGroup(await bar._prepareContext()).actions.map(action => [action.id, action.enabled]), [["move", false]],
    "greyed once its caster's Bonus Action (and the Action that may pay for it) is spent");
  bar.actor = eye;
  globalThis.canvas.tokens.controlled = [eyeToken];
  const own = (await bar._prepareContext()).groups.flatMap(entry => entry.actions.map(action => action.id));
  assert.ok(own.includes("look") && !own.includes("move"), "the eye's own bar keeps Look and leaves its caster's Move out");
});

test("a crew member's bar lists the vehicle's own Actions, not its cargo or what cargo brought", async t => {
  barGlobals(t);
  const action = (id, active, flags={}) => ({id, type: "action", name: id, flags: {wildpath: flags},
    system: {active, getActivationCost: () => ({allOf: []}), definition: {costs: {allOf: []}}}});
  const {system} = creature();
  const hero = {uuid: "Actor.hero", name: "Hero", isOwner: true, items: withGet([]), effects: [], system};
  const boat = {uuid: "Actor.boat", name: "Boat", isOwner: true, effects: [], system: {aboard: [{actorUuid: "Actor.hero", role: "crew"}]},
    items: withGet([action("ram", true), action("longsword", false), {id: "wand", type: "gear", name: "Wand", system: {active: false}},
      action("fireball", true, {grantedBy: "wand"})])};
  globalThis.canvas = {tokens: {controlled: [], placeables: [{document: {id: "boat"}, actor: boat}]}};
  const {WildPathActionBar} = await import("../module/applications/action-bar.mjs");
  const bar = new WildPathActionBar();
  bar.actor = hero;
  const crew = async () => (await bar._prepareContext()).groups.find(group => group.id === "vehicle-Actor.boat")?.actions.map(entry => entry.id);
  assert.deepEqual(await crew(), ["ram"]);
  boat.items.get("ram").system.active = false;
  assert.equal(await crew(), undefined, "only cargo: no group");
});

test("known defenses show on an Action that deals damage or applies a condition, not on one that does neither", async t => {
  barGlobals(t, {conditions: {paralyzed: {id: "paralyzed", name: "Paralyzed", img: ""}}});
  const ogre = {id: "ogre", uuid: "Actor.ogre", toObject: () => ({system: {}}), effects: [], getDamageProfile: () => ({immunities: [], resistances: [], vulnerabilities: []}),
    getConditionImmunities: () => ["paralyzed"]};
  globalThis.game = {user: {isGM: true, targets: [{document: {id: "o", name: "Ogre", actor: ogre}}]},
    i18n: {localize: key => key, format: (key, data) => `${key}${JSON.stringify(data)}`, has: () => false}};
  globalThis.canvas = {tokens: {controlled: [], placeables: []}};
  const item = (id, definition) => ({id, type: "action", name: id, system: {getActivationCost: () => ({allOf: [{capability: "action", amount: 1}]}),
    definition: {costs: {allOf: [{capability: "action", amount: 1}]}, ...definition}}});
  const system = creature().system;
  const hero = {uuid: "Actor.hero", name: "Hero", isOwner: true, effects: [], system, toObject: () => ({system}), items: withGet([
    item("strike", {damage: [{id: "d", expression: {type: "dice", number: 1, faces: 8}, damageType: "slashing"}]}), item("hold", {effects: [{type: "condition", conditionId: "paralyzed"}]}),
    item("look", {})])};
  const {WildPathActionBar} = await import("../module/applications/action-bar.mjs");
  const bar = new WildPathActionBar();
  bar.actor = hero;
  await bar._prepareContext();
  const {pointAt} = await tips();
  const on = await listening(bar);
  const known = id => pointAt(on, {tip: "action", itemId: id}).lines.filter(({text}) => /Ogre/u.test(text)).length;
  for ( const entry of hero.items ) Object.assign(entry.system.definition, {schemaVersion: 1, id: entry.id, label: entry.id});
  assert.deepEqual(["strike", "hold", "look"].map(known), [1, 1, 0]);
});

test("a pack's free Move is on its caster's bar, enabled once the caster has moved on its own turn, once (Q33)", async t => {
  barGlobals(t);
  const marker = "action:pack-move:effect-1";
  const freeMove = {id: "move", type: "action", name: "Move", system: {getActivationCost: () => ({allOf: []}), definition: {costs: {allOf: []},
    byController: true, requires: {all: [{equals: {path: "controller.ownTurn", value: true}},
      {atLeast: {path: "controller.actorSystem.resources.movement.spent", value: 1}}, {not: {hasCondition: marker}}]}}}};
  const resources = spent => ({resources: {movement: {value: 30 - spent, max: 30, spent}, reaction: {value: 1, max: 1},
    bonus: {value: 1, max: 1}, action: {value: 1, max: 1}}});
  const caster = {uuid: "Actor.caster", name: "Caster", isOwner: true, items: withGet([]), effects: [], system: resources(0)};
  const pack = {uuid: "Scene.s.Token.pack.Actor.pack", name: "Pack", isOwner: true, items: withGet([freeMove]), effects: [], statuses: new Set(),
    system: {...resources(0), companion: {kind: "summon", controllers: ["Actor.caster"]}}};
  const packToken = {document: {id: "pack"}, actor: pack};
  globalThis.canvas = {tokens: {controlled: [], placeables: [packToken]}};
  const turnOf = uuid => ({started: true, combatant: {actor: {uuid}}});
  globalThis.game = {user: {targets: []}, i18n: {localize: key => key, format: key => key}, combat: turnOf("Actor.caster")};
  const {WildPathActionBar} = await import("../module/applications/action-bar.mjs");
  const bar = new WildPathActionBar();
  bar.actor = caster;
  const enabled = async () => (await bar._prepareContext()).groups.find(group => group.id === `companion-${pack.uuid}`)?.actions
    .map(action => [action.id, action.enabled]);
  assert.deepEqual(await enabled(), [["move", false]], "on its caster's bar, greyed before the caster moves");
  caster.system = resources(10);
  assert.deepEqual(await enabled(), [["move", true]], "the caster has moved on its turn");
  globalThis.game.combat = turnOf("Actor.goblin");
  assert.deepEqual(await enabled(), [["move", false]], "not on another creature's turn");
  globalThis.game.combat = turnOf("Actor.caster");
  pack.statuses = new Set([marker]);
  assert.deepEqual(await enabled(), [["move", false]], "used once this turn");
  bar.actor = pack;
  globalThis.canvas.tokens.controlled = [packToken];
  assert.equal((await bar._prepareContext()).groups.flatMap(entry => entry.actions.map(action => action.id)).includes("move"), false,
    "not on the pack's own bar");
});

test("a spell barred only by its components stays on the bar while Subtle Spell can drop them, and is greyed without it", async () => {
  const {forbiddingRule} = await import("../module/helpers/rule-elements.mjs");
  const silenced = [{ruleElements: [{schemaVersion: 1, id: "silenced", type: "Forbid", data: {actions: {tagsAny: ["component:verbal"]}}}],
    source: {name: "Silenced"}}];
  const caster = (points) => {
    const fireball = {...srdItem("fireball-phb"), id: "fireball"};
    const actor = {name: "Sorcerer", items: [fireball, srdItem("subtle-spell-phbmmo")], effects: [], system: {resources: {action: {value: 1, max: 1},
      bonus: {value: 1, max: 1}, reaction: {value: 1, max: 1}, movement: {value: 30, max: 30}},
      pools: [{id: "font-of-magic", value: points, max: 5}, {id: "spell-slot.3", label: "3rd-level slot", value: 1, max: 1}]},
      forbiddingRule: definition => forbiddingRule(silenced, definition)};
    fireball.actor = actor;
    return actor;
  };
  const entry = actor => actionBarContext({actor}).groups.flatMap(group => group.actions).find(action => action.id === "fireball");
  assert.equal(entry(caster(5)).enabled, true, "Subtle drops its Verbal component");
  assert.equal(entry(caster(0)).enabled, false, "no Sorcery Points: no Subtle, still Silenced");
  assert.equal(entry(caster(0)).reason.by, "Silenced");
});

test("a second Action spell after Action Surge stays on the bar while Quickened Spell can cast it as a Bonus Action", async () => {
  const {forbiddingRule} = await import("../module/helpers/rule-elements.mjs");
  const surged = [{ruleElements: srdItem("action-surge-7i7o0v1dci9zx000").system.definition.effects[0].ruleElements, source: {name: "Action Surge"}}];
  const caster = (points, bonus=1) => {
    const fireball = {...srdItem("fireball-phb"), id: "fireball"};
    const actor = {name: "Sorcerer", items: [fireball, srdItem("quickened-spell-phbmmo")], effects: [], system: {resources: {action: {value: 1, max: 1},
      bonus: {value: bonus, max: 1}, reaction: {value: 1, max: 1}, movement: {value: 30, max: 30}},
      pools: [{id: "font-of-magic", value: points, max: 5}, {id: "spell-slot.3", label: "3rd-level slot", value: 1, max: 1}]},
      forbiddingRule: definition => forbiddingRule(surged, definition, {magicActionThisTurn: true})};
    fireball.actor = actor;
    return actor;
  };
  const entry = actor => actionBarContext({actor}).groups.flatMap(group => group.actions).find(action => action.id === "fireball");
  assert.equal(entry(caster(5)).enabled, true, "Quickened, it is no second Magic action");
  assert.equal(entry(caster(0)).enabled, false, "no Sorcery Points: no Quickened Spell");
  assert.equal(entry(caster(0)).reason.by, "Action Surge");
  assert.equal(entry(caster(5, 0)).enabled, true, "an Action pays for a spent Bonus Action, as the authority pays it");
});

test("an Action that takes a minute or longer is greyed in a started combat, saying why", t => {
  const previous = globalThis.game;
  t.after(() => { globalThis.game = previous; });
  const actor = creature();
  actor.items[0].system.definition = {longUse: {value: 1, units: "hours"}};
  const strike = () => actionBarContext({actor, conditions}).groups[0].actions[0];
  globalThis.game = {combat: {id: "c", started: true, round: 1, turn: 0}};
  assert.deepEqual([strike().enabled, strike().reason], [false, {key: "WILDPATH.REFUSAL.LongUse", name: "Strike"}]);
  globalThis.game = {combat: {id: "c", started: false}};
  assert.equal(strike().enabled, true);
});

test("a dead or Unconscious creature's free Action is greyed, saying why", () => {
  const actor = creature();
  actor.items[0].system.definition = {...actor.items[0].system.definition, costs: {allOf: []}};
  const strike = () => actionBarContext({actor, conditions}).groups.flatMap(group => group.actions)[0];
  assert.equal(strike().enabled, true);
  for ( const status of ["dead", "unconscious"] ) {
    actor.statuses = new Set([status]);
    assert.deepEqual([strike().enabled, strike().reason], [false, {key: "WILDPATH.REFUSAL.Down", name: actor.name ?? "", by: ""}]);
  }
});

test("an Action is greyed on another creature's turn, saying why; not for a GM", t => {
  const previous = globalThis.game;
  t.after(() => { globalThis.game = previous; });
  const actor = Object.assign(creature(), {uuid: "Actor.hero"});
  actor.items[0].system.definition = {costs: {allOf: [{capability: "action", amount: 1}]}};
  const strike = () => actionBarContext({actor, conditions}).groups[0].actions[0];
  const combatants = [{actor}, {actor: {uuid: "Actor.foe"}}];
  const combat = {id: "c", started: true, round: 1, turn: 1, combatants, combatant: combatants[1]};
  globalThis.game = {combat, combats: [combat], user: {isGM: false}};
  assert.deepEqual([strike().enabled, strike().reason], [false, {key: "WILDPATH.ACTIONBAR.Reason.OwnTurn", name: ""}]);
  globalThis.game.user.isGM = true;
  assert.equal(strike().enabled, true);
  globalThis.game.user.isGM = false;
  combat.combatant = combatants[0];
  assert.equal(strike().enabled, true);
});

test("a group folded in this browser stays folded over a redraw, and unfolding it is remembered too", async t => {
  barGlobals(t);
  let folded = [];
  let rules = "2024";
  const writes = [];
  const settings = {get: (_scope, key) => ((key === "foldedBarGroups") ? folded : ((key === "rulesVersion") ? rules : null)),
    set: async (_scope, key, value) => { writes.push(value); folded = value; }};
  globalThis.game = {user: {targets: []}, settings, i18n: {localize: key => key, format: key => key}};
  globalThis.canvas = {tokens: {controlled: [], placeables: []}};
  const {WildPathActionBar} = await import("../module/applications/action-bar.mjs");
  const bar = new WildPathActionBar();
  bar.actor = {uuid: "Actor.a", name: "A", isOwner: true, items: Object.assign([], {get: () => undefined}), effects: [],
    system: {resources: {action: {value: 1, max: 1}}}};
  const isFolded = async () => (await bar._prepareContext()).groups.find(group => group.id === "common").folded;
  assert.equal(await isFolded(), false);
  const listeners = {};
  bar.element = {addEventListener: (type, listener) => { (listeners[type] ??= []).push(listener); }, querySelector: () => null, setAttribute() {}};
  Object.getPrototypeOf(WildPathActionBar.prototype)._onFirstRender ??= async () => {};
  await bar._onFirstRender({}, {});
  const toggle = open => { for ( const listener of listeners.toggle ) listener({target: {open, dataset: {group: "common"}}}); };
  toggle(true);
  assert.deepEqual(writes, [], "the toggle of an open group being drawn writes nothing");
  toggle(false);
  assert.equal(await isFolded(), true);
  toggle(true);
  assert.deepEqual([writes, await isFolded()], [[["common"], []], false]);
  // 2014 Help on a check, for a creature with no skill proficiency.
  const offersAssist = async () => JSON.stringify((await bar._prepareContext()).groups).includes("common-assist");
  assert.equal(await offersAssist(), false);
  rules = "2014";
  assert.equal(await offersAssist(), true);
});

test("Knock out is off until its button is pressed, for that creature only, and goes along with its Actions", async t => {
  barGlobals(t);
  globalThis.canvas = {tokens: {controlled: [], placeables: []}};
  const {WildPathActionBar} = await import("../module/applications/action-bar.mjs");
  const used = [];
  const creatureOf = uuid => ({uuid, name: uuid, isOwner: true, items: Object.assign([], {get: () => ({use: async options => { used.push(options); }})}),
    effects: [], system: {resources: {action: {value: 1, max: 1}}}});
  const [fighter, other] = [creatureOf("Actor.fighter"), creatureOf("Actor.other")];
  const bar = new WildPathActionBar();
  let drawn = 0;
  bar.render = async () => { drawn += 1; };
  bar.actor = fighter;
  const {actions} = WildPathActionBar.DEFAULT_OPTIONS;
  const button = {getAttribute: () => null, dataset: {itemId: "sword", choiceId: "slot", optionId: "1"},
    closest: selector => ((selector === "[data-item-id]") ? {dataset: {itemId: "sword"}} : null)};
  const shown = async () => (await bar._prepareContext()).knockOut;
  assert.equal(await shown(), false);
  await actions.use.call(bar, {}, button);
  await actions.knockOut.call(bar);
  assert.deepEqual([await shown(), drawn], [true, 1]);
  await actions.use.call(bar, {}, button);
  await actions.useSlot.call(bar, {}, button);
  bar.actor = other;
  assert.equal(await shown(), false, "another creature's attacks still kill");
  await actions.use.call(bar, {}, button);
  bar.actor = fighter;
  await actions.knockOut.call(bar);
  await actions.use.call(bar, {}, button);
  assert.deepEqual(used.map(options => options.knockOut ?? false), [false, true, true, false, false]);
});

test("the groups by cost come in one order for every creature, whatever order its items have", () => {
  const costs = ["ki", "free", "reaction", "bonus-action", "luck", "action"];
  const items = costs.map(cost => ({id: cost, type: "action", name: cost, system: {
    getActivationCost: () => ({allOf: (cost === "free") ? [] : [{capability: cost, amount: 1}]}), definition: {}}}));
  const groups = list => actionBarContext({actor: {...creature(), items: list}, conditions}).groups.map(group => group.id);
  assert.deepEqual(groups(items), ["action", "bonus-action", "reaction", "free", "ki", "luck"]);
  assert.deepEqual(groups([...items].reverse()), ["action", "bonus-action", "reaction", "free", "luck", "ki"], "other costs keep the creature's order");
});

test("the counters: what each turn gives first, the spell slots as one entry by level, then the other pools", () => {
  const caster = creature();
  caster.system.pools = [{id: "ki", label: "Ki", value: 2, max: 2}, {id: "spell-slot.1", label: "Level 1 spell slots", value: 0, max: 4},
    {id: "spell-slot.2", label: "Level 2 spell slots", value: 3, max: 3}, {id: "pact-slot", label: "Pact Magic", value: 1, max: 1}];
  const {counters, resources} = actionBarContext({actor: caster, conditions});
  assert.deepEqual(counters.turn.map(entry => entry.id), ["economy.action", "economy.bonus-action", "economy.reaction", "economy.movement"]);
  assert.deepEqual(counters.slots.map(entry => [entry.id, entry.level, entry.current, entry.maximum, entry.depleted]),
    [["spell-slot.1", "1", 0, 4, true], ["spell-slot.2", "2", 3, 3, false]], "each keeps its id, so what an Action spends is marked");
  assert.deepEqual(counters.pools.map(entry => entry.id), ["ki", "pact-slot"]);
  assert.equal(counters.turn.length + counters.slots.length + counters.pools.length, resources.length, "none is lost");
});

test("the movement counter is of the Speed its Token is set to move with, as the ruler's", () => {
  const flier = creature();
  Object.assign(flier.system.resources.movement, {value: 10, spent: 20});
  flier.system.speeds = {walk: 30, fly: 60};
  const counter = movementAction => { const {current, maximum, meter} = actionBarContext({actor: flier, conditions, movementAction}).resources
    .find(({id}) => id === "economy.movement"); return [current, maximum, meter]; };
  assert.deepEqual(["fly", "walk", "swim", "burrow", null].map(counter), [[40, 60, 67], [10, 30, 33], [10, 30, 33], [10, 30, 33], [10, 30, 33]]);
});

test("the bar has End Turn on its creature's own turn only, and it is the turn order's button, question and all", async t => {
  t.mock.timers.enable({apis: ["setTimeout"]});
  let bar = null;
  let draws = 0;
  barGlobals(t, {ApplicationV2: class { rendered = false; async render() { bar = this; draws++; this.shown = await this._prepareContext(); } async close() {} }});
  const hooks = {};
  globalThis.Hooks = {on: (name, callback) => { (hooks[name] ??= []).push(callback); }};
  globalThis.canvas = {tokens: {controlled: [], placeables: []}};
  const hero = {...creature(), uuid: "Actor.hero", isOwner: true, items: Object.assign([], {get: () => undefined})};
  const mine = {isOwner: true, actor: hero};
  globalThis.game = {user: {isGM: false, character: hero, targets: []}, combat: {id: "c", started: true, combatant: mine},
    i18n: {localize: key => key, format: key => key}};
  const {WildPathActionBar, registerActionBar} = await import("../module/applications/action-bar.mjs?end-turn");
  registerActionBar();
  const drawn = async () => { t.mock.timers.tick(60); await new Promise(resolve => setImmediate(resolve)); return bar.shown.endTurn; };
  assert.deepEqual(await drawn(), {asking: false});
  // The turn order asks: the bar asks too, drawn anew only when what it shows changes.
  const carousel = context => { for ( const callback of hooks.renderWildPathCombatCarousel ) callback({}, {}, context, {}); };
  carousel({asking: true});
  assert.deepEqual(await drawn(), {asking: true});
  const before = draws;
  carousel({asking: true});
  assert.deepEqual([await drawn(), draws], [{asking: true}, before], "a redraw of the turn order alone draws no bar");
  carousel({asking: false});
  assert.deepEqual(await drawn(), {asking: false});
  // Another creature's turn, one this user can't end, and no fight: no button.
  const endTurn = async combat => { game.combat = combat; return (await bar._prepareContext()).endTurn; };
  assert.equal(await endTurn({id: "c", started: true, combatant: {isOwner: true, actor: {uuid: "Actor.goblin"}}}), null);
  assert.equal(await endTurn({id: "c", started: true, combatant: {isOwner: false, actor: hero}}), null);
  assert.equal(await endTurn({id: "c", started: false, combatant: mine}), null);
  assert.equal(await endTurn(null), null);
  game.user.isGM = true;
  assert.deepEqual(await endTurn({id: "c", started: true, combatant: {isOwner: false, actor: hero}}), {asking: false}, "a GM ends any turn");
  // It presses the turn order's own button.
  const pressed = [];
  globalThis.document = {querySelector: selector => ({click: () => pressed.push(selector)})};
  WildPathActionBar.DEFAULT_OPTIONS.actions.endTurn.call(bar);
  assert.deepEqual(pressed, ["#wildpath-end-turn"]);
  // The turn moved on and the bar is not redrawn yet: the second press of a double click ends no other creature's turn.
  assert.deepEqual(await drawn(), {asking: false});
  game.combat = {id: "c", started: true, combatant: {isOwner: true, actor: {uuid: "Actor.goblin"}}};
  WildPathActionBar.DEFAULT_OPTIONS.actions.endTurn.call(bar);
  assert.deepEqual([pressed.length, await drawn()], [1, null], "it is redrawn instead");
});

test("an item's name with angle brackets is as it is on its button and to its tooltip, whose template escapes it", async t => {
  const escapeHTML = text => String(text).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  barGlobals(t, {escapeHTML});
  globalThis.canvas = {tokens: {controlled: [], placeables: []}};
  const vial = {id: "vial", type: "gear", name: "Vial <red>", system: {active: false}};
  const items = [action("Flask <full>", "action"), {...action("Sip", "action"), flags: {wildpath: {grantedBy: "vial"}}}, vial];
  const {WildPathActionBar} = await import("../module/applications/action-bar.mjs?names");
  const bar = new WildPathActionBar();
  bar.actor = {...creature(), uuid: "Actor.hero", items: withGet(items), toObject: () => ({system: creature().system})};
  bar.actor.effects = [{id: "e", name: "Flask <full>", img: "flask.svg", flags: {wildpath: {conditionEffect: {conditionId: "flask"}}}}];
  const context = await bar._prepareContext();
  const actions = context.groups.flatMap(group => group.actions);
  const [flask, sip] = ["Flask <full>", "Sip"].map(id => actions.find(entry => entry.id === id));
  assert.equal(flask.label, "Flask <full>");
  assert.equal(sip.reason.name, "Vial <red>");
  const {pointAt} = await tips();
  const on = await listening(bar);
  assert.equal(pointAt(on, {tip: "action", itemId: "Flask <full>"}).name, "Flask <full>");
  assert.equal(pointAt(on, {tip: "condition", conditionId: "e"}).conditions[0].name, "Flask <full>");
  for ( const file of ["hud/action-bar", "tooltips/action", "tooltips/item", "tooltips/condition", "tooltips/roll"] ) {
    const template = readFileSync(new URL(`../templates/${file}.hbs`, import.meta.url), "utf8");
    assert.doesNotMatch(template, /\{\{\{|data-tooltip="(?:\{\{action\.label|[^"]*condition\.name)/u, file);
  }
});

test("a weapon action's button has a tooltip of its own, which tells a player nothing of an unidentified weapon's numbers", async t => {
  const {WILDPATH} = await import("../module/config.mjs");
  barGlobals(t);
  Object.assign(globalThis.CONFIG.WILDPATH, WILDPATH);
  const en = JSON.parse(readFileSync(new URL("../lang/en.json", import.meta.url), "utf8"));
  const text = key => String(key).split(".").reduce((value, part) => value?.[part], en) ?? key;
  globalThis.game = {user: {isGM: false, targets: []}, actors: [], settings: {get: (_scope, key) => ((key === "weaponActions") ? "characters" : null)},
    i18n: {localize: text, format: (key, data) => text(key).replace(/\{(\w+)\}/gu, (_all, name) => data?.[name]), has: () => false}};
  globalThis.canvas = {tokens: {controlled: [], placeables: []}};
  const sword = {...srdItem("longsword-phb"), id: "sword"};
  sword.system.getActivationCost = () => sword.system.definition.costs;
  const system = {...creature().system, abilities: {might: {value: 16}, agility: {value: 10}}, training: {weapons: ["simple", "martial"], masteries: []},
    pools: [{id: "weapon-action.bleed", label: "Bleeding Cut", value: 1, max: 1}]};
  const {WildPathActionBar} = await import("../module/applications/action-bar.mjs?weapon");
  const bar = new WildPathActionBar();
  bar.actor = {id: "hero", uuid: "Actor.hero", type: "character", name: "Hero", isOwner: true, effects: [], system, toObject: () => ({system}),
    items: Object.assign([sword], {get: id => ((id === "sword") ? sword : undefined)})};
  await bar._prepareContext();
  const {pointAt} = await tips();
  const on = await listening(bar);
  const read = () => pointAt(on, {tip: "action", itemId: "common-weapon:bleed:sword"});
  assert.match(read().name, /Bleeding Cut/u);
  assert.match(read().lines.map(({text}) => text).join("\n"), /1d8/u);
  sword._source = {system: {identified: false, unidentified: {name: "Old sword"}}};
  assert.deepEqual(read().lines ?? [], []);
  game.user.isGM = true;
  assert.match(read().lines.map(({text}) => text).join("\n"), /1d8/u, "the GM reads it");
});

test("pointing at an Action adds what it would do to each target, and a slot's button the same with the concentration it ends", async t => {
  barGlobals(t, {escapeHTML: text => String(text).replaceAll("&", "&amp;")});
  const en = JSON.parse(readFileSync(new URL("../lang/en.json", import.meta.url), "utf8"));
  const text = key => key.split(".").reduce((value, part) => value?.[part], en) ?? key;
  const system = {...creature().system, pools: [{id: "spell-slot.1", label: "Spell Slots", value: 2, max: 2}]};
  const targetSystem = {resources: {health: {value: 5, max: 9}}, pools: []};
  const target = {id: "imp", uuid: "Actor.imp", type: "npc", effects: [], items: [], system: targetSystem, toObject: () => ({system: targetSystem}),
    getDamageProfile: () => ({resistances: ["fire"]})};
  const cost = {allOf: [{capability: "action", amount: 1}]};
  const bolt = {id: "bolt", type: "action", name: "Bolt", system: {getActivationCost: () => cost, definition: {schemaVersion: 1, id: "bolt", label: "Bolt", costs: cost,
    targeting: {type: "single", required: true, count: 1}, save: {ability: "agility", dc: {value: 12}},
    damage: [{id: "b", expression: {type: "dice", number: 2, faces: 6}, damageType: "fire", saveOutcomePolicy: {success: "none", failure: "full"}}]}}};
  const bless = {...srdItem("bless-phbsplBless00000"), id: "bless"};
  bless.system.getActivationCost = () => bless.system.definition.costs;
  const held = {uuid: "Actor.hero.ActiveEffect.held", id: "held", name: "Haste", flags: {wildpath: {conditionEffect: {concentration: {sourceRef: "uuid:Actor.hero"}}}}};
  const hero = {id: "hero", uuid: "Actor.hero", name: "Hero", isOwner: true, effects: [held], system, toObject: () => ({system}), items: withGet([bolt, bless])};
  globalThis.game = {user: {isGM: true, targets: [{document: {id: "i", name: "Imp & Co", actor: target}}]}, actors: [hero],
    i18n: {localize: text, format: (key, data) => text(key).replace(/\{(\w+)\}/gu, (_all, name) => data?.[name]), has: () => false}};
  globalThis.canvas = {tokens: {controlled: [], placeables: []}};
  const {WildPathActionBar} = await import("../module/applications/action-bar.mjs");
  const bar = new WildPathActionBar();
  bar.actor = hero;
  await bar._prepareContext();
  const {pointAt} = await tips();
  const on = await listening(bar);
  const read = dataset => pointAt(on, {tip: "action", ...dataset});
  const tooltip = dataset => { const {name, reason, lines} = read(dataset); return [name, reason, ...lines.map(({text}) => text)].filter(Boolean).join("\n"); };
  const shown = tooltip({itemId: "bolt"});
  assert.match(shown, /2~12 Fire \(2d6\)/u);
  assert.match(shown, /\nImp & Co: 1~6 Fire if it fails\nImp & Co: 0 Fire if it succeeds\nImp & Co: Could kill it$/u);
  assert.equal(read({itemId: "bolt"}).lines.at(-1).strong, true);
  system.resources.action.value = 0;
  await bar._prepareContext();
  const spent = read({itemId: "bolt"});
  assert.equal(spent.reason, "No Action left");
  assert.doesNotMatch(tooltip({itemId: "bolt"}), /Imp/u, "one that can't be used does nothing to anyone");
  system.resources.action.value = 1;
  await bar._prepareContext();
  const [one] = game.user.targets;
  game.user.targets = Array.from({length: 40}, (_, index) => ({document: {...one.document, id: `i${index}`}}));
  const crowd = tooltip({itemId: "bolt"});
  assert.equal(crowd.match(/if it fails/gu).length, 12, "a crowd does not fill the screen");
  assert.match(crowd, /\nMore targets not shown: 28$/u);
  game.user.targets = [one];
  game.user.isGM = false;
  await bar._prepareContext();
  assert.doesNotMatch(tooltip({itemId: "bolt"}), /Imp/u, "a player's plain range is the tooltip's own");
  const [{choiceId, optionId}] = (await bar._prepareContext()).groups.flatMap(({actions}) => actions).find(({id}) => id === "bless").slots;
  const slot = tooltip({itemId: "bless", choiceId, optionId});
  assert.match(slot, /^Spell Slots\n[^]*Ends your concentration on Haste\.$/u);
});

test("a counter shows the Actions it pays for, usable or not: either cost, a choice's added cost and the points an amount is paid with", () => {
  const either = {...action("Smite", "action"), system: {getActivationCost: () => ({anyOf: [[{capability: "bonus-action", amount: 1}], [{capability: "ki", amount: 9}]]})}};
  const added = action("Flurry", "action");
  added.system.definition = {id: "flurry", costs: {allOf: [{capability: "action", amount: 1}]}, configuration: [
    {id: "more", type: "option", options: [{id: "no"}, {id: "yes", effects: [{type: "add-cost", cost: {allOf: [{capability: "ki", amount: 1}]}}]}]}]};
  const hands = action("Hands", "action");
  hands.system.definition = {id: "hands", costs: {allOf: [{capability: "action", amount: 1}]}, configuration: [
    {id: "points", type: "number", effects: [{type: "spend-amount", resourceId: "ki"}]}]};
  const hero = {...creature({action: 0}), items: [action("Strike", "action"), either, added, hands]};
  const costs = Object.fromEntries(actionBarContext({actor: hero, conditions}).groups.flatMap(group => group.actions).map(entry => [entry.id, entry.costs]));
  assert.deepEqual(costs, {Strike: "economy.action", Smite: "economy.bonus-action ki", Flurry: "economy.action ki", Hands: "economy.action ki"});
});

test("clicking a counter shows only the Actions that spend it, in folded groups too; clicking it again or Escape shows all", async t => {
  t.mock.timers.enable({apis: ["setTimeout"]});
  let bar = null;
  barGlobals(t, {ApplicationV2: class { rendered = true; async render() { bar = this; } async close() {} }});
  const hooks = [];
  globalThis.window = {addEventListener: (type, listener) => { hooks.push([type, listener]); }};
  t.after(() => { delete globalThis.window; });
  globalThis.Hooks = {on: () => {}};
  globalThis.canvas = {tokens: {controlled: [], placeables: []}};
  const hero = {...creature(), uuid: "Actor.hero", isOwner: true};
  globalThis.game = {user: {character: hero, targets: []}, settings: {get: (_scope, key) => ((key === "foldedBarGroups") ? ["common"] : null)},
    i18n: {localize: key => key, format: key => key}};
  const {WildPathActionBar, registerActionBar} = await import("../module/applications/action-bar.mjs?only");
  registerActionBar();
  t.mock.timers.tick(60);
  const entry = costs => ({dataset: {costs}, hidden: false});
  const group = (id, open, entries, extras=[]) => ({dataset: {group: id}, open, hidden: false, entries,
    querySelectorAll: selector => ((selector === ".bar-weapon-action") ? extras : entries)});
  // The second one's weapon actions.
  const weaponActions = [entry("economy.action"), entry("ki")];
  const [action, common] = [group("action", true, [entry("economy.action"), entry("economy.action ki")], weaponActions), group("common", false, [entry("ki")])];
  const counter = id => {
    const button = {pressed: "false", setAttribute(_name, value) { this.pressed = value; }};
    return {dataset: {resourceId: id}, button, classList: {toggle() {}}, querySelector: selector => ((selector === ".bar-counter") ? button : null), closest() { return this; }};
  };
  const counters = ["economy.action", "ki", "rage"].map(counter);
  const none = {textContent: ""};
  const marked = new Set();
  const groups = {classList: {toggle: (name, on) => (on ? marked.add(name) : marked.delete(name))}, style: {}, offsetWidth: 500, offsetHeight: 80, querySelectorAll: () => [action, common], querySelector: () => none};
  bar.element = {querySelector: selector => ((selector === ".bar-groups") ? groups : null), querySelectorAll: () => counters};
  const click = index => WildPathActionBar.DEFAULT_OPTIONS.actions.onlyResource.call(bar, {}, counters[index]);
  const shown = () => [action, common].map(({hidden, open, entries}) => [hidden, open, entries.map(each => each.hidden)]);
  const all = [[false, true, [false, false]], [false, false, [false]]];
  click(1);
  assert.deepEqual(shown(), [[false, true, [true, false]], [false, true, [false]]]);
  assert.deepEqual([counters.map(({button}) => button.pressed), groups.style], [["false", "true", "false"], {minWidth: "500px", minHeight: "80px"}],
    "the bar keeps its size, so the counter stays under the pointer");
  assert.deepEqual(weaponActions.map(({hidden}) => hidden), [true, false], "a weapon keeps only the small buttons that spend it");
  assert.ok(marked.has("only"), "a folded bar shows them too");
  click(1);
  assert.equal(marked.has("only"), false);
  assert.deepEqual(weaponActions.map(({hidden}) => hidden), [false, false]);
  assert.deepEqual([shown(), groups.style, counters[1].button.pressed], [all, {minWidth: "", minHeight: ""}, "false"]);
  click(2);
  assert.deepEqual([shown().map(([hidden]) => hidden), none.textContent], [[true, true], "WILDPATH.ACTIONBAR.NoneSpend"]);
  click(0);
  assert.deepEqual([shown().map(([hidden]) => hidden), none.textContent], [[false, true], ""], "another counter takes its place");
  // Escape: ours only while something is hidden, and never a field's or a window's.
  const [[type, listener]] = hooks;
  // A drag under way is Foundry's to end.
  globalThis.canvas.currentMouseManager = {};
  assert.equal(type, "keydown");
  const press = (key, inField=false) => {
    let kept = 0;
    listener({key, target: {closest: () => (inField ? {} : null)}, preventDefault: () => { kept++; }, stopImmediatePropagation: () => { kept++; }});
    return kept;
  };
  assert.deepEqual([press("Escape"), shown()[1][0]], [0, true]);
  globalThis.canvas.currentMouseManager = null;
  assert.deepEqual([press("a"), press("Escape", true), shown()[1][0]], [0, 0, true]);
  assert.deepEqual([press("Escape"), shown(), press("Escape")], [2, all, 0], "the next Escape is Foundry's");
  // A pool whose id has a space; and a bar closed and shown again starts with every Action.
  counters.push(counter("ki points"));
  common.entries[0].dataset.costs = "ki%20points";
  click(3);
  assert.deepEqual(shown(), [[true, true, [true, true]], [false, true, [false]]]);
  const redrawn = {...bar.element, addEventListener() {}, setAttribute() {}};
  bar.element = redrawn;
  Object.getPrototypeOf(WildPathActionBar.prototype)._onFirstRender ??= async () => {};
  await bar._onFirstRender({}, {});
  assert.equal(press("Escape"), 0, "nothing was hidden any more");
});

test("what blocks a counter or a slot is escaped in the tooltip only, and a pool whose id has a space is found by its Actions", async t => {
  barGlobals(t, {escapeHTML: text => text.replaceAll("<", "&lt;")});
  globalThis.canvas = {tokens: {controlled: [], placeables: []}};
  const bless = {...srdItem("bless-phbsplBless00000"), id: "bless"};
  const items = [bless, action("Kick", "ki points"), {...action("Leap", "ki points"), system: {getActivationCost: () => ({allOf: [{capability: "ki points", amount: 9}]})}}];
  const hero = {...creature(), uuid: "Actor.hero", items: withGet(items), resourceCapNames: () => ["Ogre <x>"]};
  hero.system.resourceCaps = {bonus: 0, "spell-slot.1": 0};
  hero.system.resources.bonus = {value: 0, max: 0};
  hero.system.pools = [{id: "spell-slot.1", label: "L1", value: 0, max: 2}, {id: "spell-slot.2", label: "L2", value: 1, max: 2}, {id: "ki points", label: "Ki", value: 2, max: 3}];
  const {WildPathActionBar} = await import("../module/applications/action-bar.mjs?blocked");
  const bar = new WildPathActionBar();
  bar.actor = hero;
  const {resources, groups} = await bar._prepareContext();
  const {by, tooltipBy} = resources.find(({id}) => id === "economy.bonus-action").cap;
  assert.deepEqual([by, tooltipBy], ["Ogre <x>", "Ogre &lt;x>"], "a screen reader's text is no HTML");
  const entry = id => groups.flatMap(group => group.actions).find(view => view.id === id);
  assert.equal(entry("bless").slots[0].reason.by, "Ogre <x>", "its tooltip's template escapes it");
  assert.deepEqual([entry("Kick").costs, entry("Kick").spends, entry("Leap").lacks], ["ki%20points", "ki%20points", "ki%20points"]);
  const template = readFileSync(new URL("../templates/hud/action-bar.hbs", import.meta.url), "utf8");
  assert.match(template, /data-tooltip="[^\n]*by=resource\.cap\.tooltipBy\}\}<br>/u);
  assert.match(template, /for-readers">\{\{localize resource\.cap\.key name=resource\.cap\.name by=resource\.cap\.by\}\}/u);
});

test("a counter of few uses shows them one by one, each turn counter in a shape of its own; movement is a bar, more is a number", () => {
  const hero = creature({action: 0});
  hero.system.resources.movement.value = 15;
  hero.system.pools = [{id: "spell-slot.1", label: "L1", value: 2, max: 4}, {id: "ki", label: "Ki", value: 5, max: 5}];
  assert.deepEqual(actionBarContext({actor: hero, conditions}).resources.map(({id, pips, meter}) => [id, pips?.icon, pips?.left, meter]), [
    ["economy.action", "fa-circle", [false], undefined], ["economy.bonus-action", "fa-triangle", [true], undefined],
    ["economy.reaction", "fa-diamond", [true], undefined], ["economy.movement", undefined, undefined, 50],
    ["spell-slot.1", "fa-square", [true, true, false, false], undefined], ["ki", undefined, undefined, undefined]]);
  const template = readFileSync(new URL("../templates/hud/action-bar.hbs", import.meta.url), "utf8");
  assert.match(template, /class="bar-count \{\{#if resource\.pips\}\}for-readers/u, "a screen reader still reads the number");
});

test("an Action that can't be paid names the counters it lacks, for the bar to mark; one stopped by anything else names none", () => {
  const items = [action("Strike", "action"), action("Kick", "ki"), action("Jab", "bonus-action")];
  const hero = {...creature({action: 0}), items};
  hero.system.pools[0].value = 0;
  const lacks = () => Object.fromEntries(actionBarContext({actor: hero, conditions}).groups.flatMap(group => group.actions).map(entry => [entry.id, entry.lacks]));
  assert.deepEqual(lacks(), {Strike: "economy.action", Kick: "ki", Jab: ""});
  hero.system.resources.action.value = 1;
  hero.forbiddingRule = () => ({name: "Silenced", reason: "WILDPATH.REFUSAL.Forbidden"});
  assert.deepEqual(lacks(), {Strike: "", Kick: "ki", Jab: ""});
});

test("each bar button is marked with what of the turn it takes: the counter it spends now, free, or nothing for a pool's", () => {
  const costing = (id, cost) => ({...action(id, "action"), system: {getActivationCost: () => cost}});
  const ask = capability => ({capability, amount: 1});
  const items = [action("Strike", "action"), action("Jab", "bonus-action"), action("Shield", "reaction"), action("Kick", "ki"),
    costing("Talk", {allOf: []}), costing("Either", {anyOf: [[ask("bonus-action")], [ask("ki")]]})];
  const hero = {...creature(), items};
  const marks = () => Object.fromEntries(actionBarContext({actor: hero, conditions}).groups.flatMap(group => group.actions)
    .map(({id, takes}) => [id, takes && [takes.kind, takes.icon, takes.label]]));
  assert.deepEqual(marks(), {Strike: ["action", "fa-circle", "WILDPATH.RESOURCES.Action"], Jab: ["bonus-action", "fa-triangle", "WILDPATH.RESOURCES.BonusAction"],
    Shield: ["reaction", "fa-diamond", "WILDPATH.RESOURCES.Reaction"], Kick: null, Talk: ["free", "fa-circle", "WILDPATH.BUILDER.Costs.Free"], Either: null},
    "Either is paid with Ki while it has some");
  hero.system.pools[0].value = 0;
  assert.equal(marks().Either[0], "bonus-action");
  Object.assign(hero.system.resources, {action: {value: 0, max: 1}, bonus: {value: 0, max: 1}});
  const spent = marks();
  assert.deepEqual([spent.Strike[0], spent.Jab[0], spent.Either[0]], ["action", "bonus-action", "bonus-action"], "a greyed one keeps its mark");
  // One a rule forbids (Silenced, Transformed) can be paid for, and still isn't free.
  const barred = {...creature(), forbiddingRule: () => ({name: "Silenced", reason: "WILDPATH.REFUSAL.Forbidden"})};
  barred.items = [{...items[0], system: {...items[0].system, definition: {id: "strike"}}}];
  const [strike] = actionBarContext({actor: barred, conditions}).groups[0].actions;
  assert.deepEqual([strike.enabled, strike.takes.kind], [false, "action"]);
  const template = readFileSync(new URL("../templates/hud/action-bar.hbs", import.meta.url), "utf8");
  assert.match(template, /aria-label="\{\{action\.label\}\}\{\{#if action\.takes\}\} \(\{\{localize action\.takes\.label\}\}\)/u);
});

test("a controlled creature's Action is marked with what it costs its controller, a vehicle's own with its own cost", () => {
  const own = {allOf: [{capability: "action", amount: 1}]};
  const roll = {...action("Roll", "action"), system: {getActivationCost: () => ({allOf: []}), definition: {costs: {allOf: []}, controllerCosts: {allOf: [{capability: "bonus-action", amount: 1}]}}}};
  const ram = {...action("Ram", "action"), system: {getActivationCost: () => own, definition: {costs: own}}};
  const [first, second] = actionBarContext({actor: {...creature(), items: [ram, roll]}, controller: {uuid: "Actor.c", system: creature().system}, conditions}).groups.flatMap(group => group.actions);
  assert.deepEqual([first, second].map(({id, takes, costs}) => [id, takes.kind, costs]).sort(), [["Ram", "action", ""], ["Roll", "bonus-action", "economy.bonus-action"]]);
});

test("every setting that is read has a button: on its Action, else on its own among the reactions; one nothing reads has none", async t => {
  const trigger = data => ({type: "Trigger", data});
  const withRules = (item, ...ruleElements) => ({...item, system: {...item.system, ruleElements}});
  const feature = (id, ...rules) => withRules({id, type: "feature", name: id, img: `${id}.svg`}, ...rules);
  const use = {configuration: [{id: "use"}]};
  const named = action("Named", "action");
  named.system = {...named.system, definition: {id: "named-action"}};
  const items = [withRules(action("Smite", "bonus-action"), trigger({kind: "reaction", event: "attack.hit"})), action("Strike", "action"), named,
    {...feature("foretelling"), flags: {wildpath: {portentDice: 2, reactionPolicy: "never"}}},
    {...feature("luck"), flags: {wildpath: {rollModeOffer: {tests: ["save"], side: "self", add: "advantage"}}}},
    {...feature("rune"), flags: {wildpath: {rollModeOffer: {tests: ["save"], side: "both", others: true, add: "advantage"}}}},
    feature("ward", trigger({kind: "reaction", action: {}})), feature("forced", trigger({kind: "reaction", action: {}, policy: "always"})),
    // A save its own hit brings (a Ghoul's Claw) is nobody's choice: no toggle.
    withRules(action("Claw (save)", "action"), trigger({kind: "reaction", event: "attack.hit", policy: "always"})),
    feature("names", trigger({kind: "reaction", reaction: {actionId: "named-action"}})),
    feature("recovery", trigger({event: "rest.completed", action: use})), feature("plain", trigger({event: "rest.completed", action: {}})),
    {...feature("off", trigger({kind: "reaction", action: {}})), system: {active: false, ruleElements: [trigger({kind: "reaction", action: {}})]}}];
  const groups = actionBarContext({actor: {...creature(), items}, conditions}).groups;
  assert.deepEqual(groups.map(group => group.id), ["action", "bonus-action", "reaction"]);
  const policies = Object.fromEntries(groups.flatMap(group => group.actions.map(entry => [entry.id, entry.policy?.id])));
  assert.deepEqual(policies, {Smite: "matters", Strike: undefined, "Claw (save)": undefined, Named: "matters", foretelling: "never", luck: "disadvantage", rune: "matters", ward: "matters", recovery: "matters"});
  assert.deepEqual(groups[2].actions.map(entry => [entry.id, entry.setting, entry.img]),
    [["foretelling", true, "foretelling.svg"], ["luck", true, "luck.svg"], ["rune", true, "rune.svg"], ["ward", true, "ward.svg"], ["recovery", true, "recovery.svg"]]);
  assert.deepEqual(actionBarContext({actor: {...creature(), items}, controller: {uuid: "Actor.c", system: creature().system}, conditions}).groups
    .flatMap(group => group.actions).filter(entry => entry.setting), [], "not on its controller's bar");
  // Its click changes that Item's setting.
  barGlobals(t);
  t.mock.timers.enable({apis: ["setTimeout"]});
  const {WildPathActionBar} = await import("../module/applications/action-bar.mjs");
  const bar = new WildPathActionBar();
  const written = [];
  bar.actor = {uuid: "Actor.a", items: {get: id => ({...items.find(item => item.id === id), setFlag: async (...args) => { written.push(args); }})}};
  await WildPathActionBar.DEFAULT_OPTIONS.actions.reactionPolicy.call(bar, {}, {dataset: {itemId: "foretelling"}, closest: () => null});
  assert.deepEqual(written, [["wildpath", "reactionPolicy", "matters"]]);
  // One that could be offered on every d20 has more settings, chosen in a window; closed, nothing changes.
  const {default: lang} = await import("../lang/en.json", {with: {type: "json"}});
  const {ROLL_ASK_POLICIES} = await import("../module/helpers/automation-events.mjs");
  const dialogs = [];
  let picked = null;
  globalThis.game.i18n.format ??= key => key;
  globalThis.foundry.utils = {...globalThis.foundry.utils, escapeHTML: text => text};
  globalThis.foundry.applications.api.DialogV2 = {wait: async options => { dialogs.push(options);
    if ( !picked ) return null;
    const answer = new FormData();
    answer.set("policy", picked);
    return answer; }};
  const press = (event={detail: 1}) => WildPathActionBar.DEFAULT_OPTIONS.actions.reactionPolicy.call(bar, event, {name: "policy:reaction:luck", dataset: {itemId: "luck"}, closest: () => null});
  await press();
  assert.equal(written.length, 1);
  // Opened with a key, it gives the keyboard back to the toggle.
  let focused = null;
  Object.defineProperty(bar, "element", {value: {querySelector: selector => ({dataset: {}, focus() { focused = selector; }, matches: () => true})}});
  await press();
  assert.equal(focused, null, "a click keeps the canvas keys");
  await press({detail: 0});
  assert.equal(focused, '[name="policy:reaction:luck"]');
  picked = "saves";
  await press();
  assert.deepEqual(written[1], ["wildpath", "reactionPolicy", "saves"]);
  assert.deepEqual([...dialogs[0].content.matchAll(/value="(\w+)"/gu)].map(([, id]) => id), [...ROLL_ASK_POLICIES]);
  assert.match(dialogs[0].content, /value="disadvantage" checked/u, "asks only to cancel until it is set");
  for ( const id of ROLL_ASK_POLICIES ) assert.deepEqual(Object.keys(lang.WILDPATH.ROLLASK[id]), ["Name", "Hint", "Set"]);
  const shown = policy => actionBarContext({actor: {...creature(), items: [{...items[4], flags: {wildpath: {...items[4].flags.wildpath, reactionPolicy: policy}}}]}, conditions})
    .groups.flatMap(group => group.actions)[0].policy;
  assert.deepEqual([shown("saves").id, shown("saves").label], ["saves", "WILDPATH.ROLLASK.saves.Set"]);
});

test("a second click on End concentration while it asks opens no second window", async t => {
  barGlobals(t);
  const {WildPathActionBar} = await import("../module/applications/action-bar.mjs");
  let asked = 0, answer = null;
  globalThis.foundry.applications.api.DialogV2 = {confirm: () => { asked++; return new Promise(resolve => { answer = resolve; }); }};
  const actor = {id: "a", uuid: "Actor.a", items: [], effects: [{id: "m", name: "Bless", uuid: "E.m",
    flags: {wildpath: {conditionEffect: {concentration: {sourceRef: "uuid:Actor.a"}}}}}]};
  globalThis.game.actors = [actor];
  globalThis.game.scenes = [];
  const bar = Object.assign(new WildPathActionBar(), {actor});
  const click = () => WildPathActionBar.DEFAULT_OPTIONS.actions.endConcentration.call(bar, {}, {dataset: {cast: ""}});
  const first = click();
  await click();
  assert.equal(asked, 1);
  answer(false);
  await first;
  void click();
  assert.equal(asked, 2, "asked again once the first is answered");
});

test("the whole bar folds to its creature and the turn's counters, beside the groups already folded, and back", async t => {
  barGlobals(t);
  let folded = ["common"];
  globalThis.game.settings = {get: (_scope, key) => ((key === "foldedBarGroups") ? folded : null), set: async (_scope, _key, value) => { folded = value; }};
  const {WildPathActionBar} = await import("../module/applications/action-bar.mjs?fold");
  let renders = 0;
  const click = () => WildPathActionBar.DEFAULT_OPTIONS.actions.foldBar.call({render: async () => { renders += 1; }});
  await click();
  assert.deepEqual(folded, ["common", "bar"]);
  await click();
  assert.deepEqual([folded, renders], [["common"], 2]);
});
