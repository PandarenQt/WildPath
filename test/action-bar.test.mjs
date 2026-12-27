import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {actionBarContext} from "../module/helpers/action-bar-context.mjs";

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

test("Legendary Resistance's counter shows its setting: Ask by default, the creature's own", () => {
  const dragon = creature();
  dragon.system.pools.push({id: "legendary-resistance", label: "Legendary Resistance", value: 3, max: 3});
  const policy = actor => actionBarContext({actor, conditions}).resources.find(resource => resource.id === "legendary-resistance").policy.id;
  assert.equal(policy(dragon), "ask");
  assert.equal(policy({...dragon, flags: {wildpath: {commonPolicies: {"legendary-resistance": "always"}}}}), "always");
  assert.equal(actionBarContext({actor: dragon, conditions}).resources.find(resource => resource.id === "ki").policy, undefined);
});

test("each reaction on the bar shows whether it asks, is used automatically, or never", () => {
  const hero = creature();
  hero.items.push(action("Parry", "reaction"), {...action("Riposte", "reaction"), flags: {wildpath: {reactionPolicy: "always"}}});
  const reactions = actionBarContext({actor: hero, conditions}).groups.find(group => group.id === "reaction").actions;
  assert.deepEqual(reactions.map(entry => [entry.label, entry.policy.id, entry.policy.label]), [
    ["Parry", "ask", "WILDPATH.ACTIONBAR.Policy.Ask"], ["Riposte", "always", "WILDPATH.ACTIONBAR.Policy.Always"]]);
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
  wand.system.attunement = "attuned";
  assert.equal(entry().enabled, true);
});

test("what a magic item's binding carries is ready only while a binding of its key gives its benefits (an Oathbow's Swear Oath, Q43)", async () => {
  // A template's own (Luck Blade's Wish) are its binding's grantedActions instead (enchantment-content.test.mjs).
  const {readFileSync} = await import("node:fs");
  const packed = JSON.parse(readFileSync("packs/_source/srd-items/oathbow-swear-oath-hewrl9312fht0000.json", "utf8")).system.definition;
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
  const {readdirSync, readFileSync} = await import("node:fs");
  const read = prefix => JSON.parse(readFileSync(`packs/_source/srd-items/${readdirSync("packs/_source/srd-items")
    .find(file => file.startsWith(prefix))}`, "utf8"));
  const fireball = {...read("fireball-phb"), id: "fireball"};
  const bolt = {...read("fire-bolt-"), id: "bolt"};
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
  assert.deepEqual(groups[1].actions[0].slots.map(slot => [slot.level, slot.choiceId]), [[3, "spell-slot"], [5, "spell-slot"]],
    "a spent 4th-level slot has no button");
  // What the bar marks: the Action and the cheapest slot for the spell's own button, each slot's own for its button.
  assert.deepEqual([groups[0].actions[0].spends, groups[1].actions[0].spends, groups[1].actions[0].slots.map(slot => slot.spends)],
    ["economy.action", "economy.action spell-slot.3", ["economy.action spell-slot.3", "economy.action spell-slot.5"]]);
  assert.equal(groups[0].actions[0].slots, undefined, "a cantrip spends no slot");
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

test("a Ritual's slot button is named as one, unless its creature casts it free anyway (Spell Mastery)", async () => {
  const {readdirSync, readFileSync} = await import("node:fs");
  const detect = {...JSON.parse(readFileSync(`packs/_source/srd-items/${readdirSync("packs/_source/srd-items")
    .find(file => file.startsWith("detect-magic-"))}`, "utf8")), id: "detect"};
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
  const {readdirSync, readFileSync} = await import("node:fs");
  const read = prefix => JSON.parse(readFileSync(`packs/_source/srd-items/${readdirSync("packs/_source/srd-items")
    .find(file => file.startsWith(prefix))}`, "utf8"));
  const contingency = {...read("contingency-"), id: "contingency"};
  const fireball = read("fireball-phb");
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
  const fs = await import("node:fs");
  const aim = JSON.parse(fs.readFileSync("packs/_source/srd-items/steady-aim-phbrgeSteadyAim0.json", "utf8"));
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

test("Reckless Attack (SRD) is greyed once its creature has made an attack roll this combat turn", async () => {
  const fs = await import("node:fs");
  const reckless = JSON.parse(fs.readFileSync("packs/_source/srd-items/reckless-attack-18a07pfv69929000.json", "utf8"));
  const previous = globalThis.game;
  globalThis.game = {combat: {id: "c", round: 2, turn: 1, started: true}};
  try {
    const actor = {name: "Barbarian", flags: {}, items: [{id: "reckless", type: "action", name: reckless.name, system: reckless.system}],
      effects: [], system: {resources: {action: {value: 1, max: 1}, bonus: {value: 1, max: 1}, reaction: {value: 1, max: 1},
        movement: {value: 30, max: 30, spent: 0}}, pools: []}};
    const entry = () => actionBarContext({actor}).groups.flatMap(group => group.actions).find(action => action.id === "reckless");
    actor.flags = {wildpath: {attackTurn: "c:2:0"}};
    assert.equal(entry().enabled, true, "an attack on an earlier turn doesn't count");
    actor.flags = {wildpath: {attackTurn: "c:2:1"}};
    assert.deepEqual([entry().enabled, entry().disabledCode], [false, "REQUIRES_NOT_MET"], "it already attacked this turn");
  } finally {
    globalThis.game = previous;
  }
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
  assert.deepEqual([basking({inSunlight: true}), basking({inSunlight: false})], [null, "WILDPATH.ACTIONBAR.Reason.Requires"]);
  const transformed = {...hero, forbiddingRule: () => ({reason: "WILDPATH.REFUSAL.Transformed", name: "Polymorph"})};
  assert.deepEqual(actionUnavailableReason({actor: transformed, action: strike}),
    {key: "WILDPATH.REFUSAL.Transformed", name: "Hero", by: "Polymorph"});
  // A common action is no Item of the creature's: it is checked as the bar's common group checks it.
  assert.equal(actionUnavailableReason({actor: creature({action: 0}), action: action("common-dash", "action")}).key,
    "WILDPATH.ACTIONBAR.Reason.Spent");
});

test("a Bonus Action an Action could pay instead names both spent resources as alternatives, in the game's language", () => {
  const hero = {...creature({action: 0}), system: {...creature().system, resources: {...creature().system.resources,
    action: {value: 0, max: 1}, bonus: {value: 0, max: 1}}}};
  const jab = () => actionBarContext({actor: hero}).groups.flatMap(group => group.actions).find(entry => entry.id === "Jab").reason;
  assert.deepEqual(jab(), {key: "WILDPATH.ACTIONBAR.Reason.Spent", name: "WILDPATH.RESOURCES.BonusAction or WILDPATH.RESOURCES.Action"});
  const previous = globalThis.game;
  globalThis.game = {i18n: {lang: "fr"}};
  try {
    assert.equal(jab().name, "WILDPATH.RESOURCES.BonusAction ou WILDPATH.RESOURCES.Action");
  } finally {
    globalThis.game = previous;
  }
});

test("an Action nothing on its creature can pay says so: the choice it lacks by name (no spell slot of any level), else its cost", async () => {
  const {readdirSync, readFileSync} = await import("node:fs");
  const {actionUnavailableReason} = await import("../module/helpers/action-bar-context.mjs");
  const fireball = {...JSON.parse(readFileSync(`packs/_source/srd-items/${readdirSync("packs/_source/srd-items")
    .find(file => file.startsWith("fireball-phb"))}`, "utf8")), id: "fireball"};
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

test("Item#use refuses an Action it can't pay for or is forbidden before any choice or area is asked", async t => {
  const keys = ["Item", "game", "ui"];
  const saved = Object.fromEntries(keys.map(key => [key, globalThis[key]]));
  t.after(() => { for ( const key of keys ) globalThis[key] = saved[key]; });
  globalThis.Item = class { constructor(data) { Object.assign(this, data); } };
  const {default: WildPathItem} = await import("../module/documents/item.mjs");
  const declared = [];
  const warnings = [];
  globalThis.game = {wildpath: {executeActionIntent: async intent => { declared.push(intent); return {ok: true}; }},
    i18n: {localize: key => `<${key}>`, format: (key, data) => `${key}${JSON.stringify(data)}`}};
  globalThis.ui = {notifications: {warn: message => warnings.push(message)}};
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
  const keys = ["Item", "game", "ui"];
  const saved = Object.fromEntries(keys.map(key => [key, globalThis[key]]));
  t.after(() => { for ( const key of keys ) globalThis[key] = saved[key]; });
  globalThis.Item = class { constructor(data) { Object.assign(this, data); } };
  const {default: WildPathItem} = await import("../module/documents/item.mjs");
  const declared = [];
  globalThis.game = {wildpath: {executeActionIntent: async intent => { declared.push(intent); return {ok: true}; }},
    i18n: {localize: key => key, format: key => key}};
  globalThis.ui = {notifications: {warn: message => assert.fail(message)}};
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

test("Item#use asks for a selected Token when its Actor has several, before any choice or area is asked", async t => {
  const keys = ["Item", "game", "ui", "canvas"];
  const saved = Object.fromEntries(keys.map(key => [key, globalThis[key]]));
  t.after(() => { for ( const key of keys ) globalThis[key] = saved[key]; });
  globalThis.Item = class { constructor(data) { Object.assign(this, data); } };
  const {default: WildPathItem} = await import("../module/documents/item.mjs");
  const declared = [];
  const warnings = [];
  globalThis.game = {wildpath: {executeActionIntent: async intent => { declared.push(intent); return {ok: true}; }},
    i18n: {localize: key => key, format: key => key}};
  globalThis.ui = {notifications: {warn: message => warnings.push(message)}};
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
  const keys = ["Item", "game", "ui", "canvas", "fromUuid"];
  const saved = Object.fromEntries(keys.map(key => [key, globalThis[key]]));
  t.after(() => { for ( const key of keys ) globalThis[key] = saved[key]; });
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
  const keys = ["Item", "game", "ui"];
  const saved = Object.fromEntries(keys.map(key => [key, globalThis[key]]));
  t.after(() => { for ( const key of keys ) globalThis[key] = saved[key]; });
  globalThis.Item = class { constructor(data) { Object.assign(this, data); } };
  const {default: WildPathItem} = await import("../module/documents/item.mjs");
  const warnings = [];
  globalThis.game = {wildpath: {executeActionIntent: async () => ({ok: true})},
    i18n: {localize: key => key, format: (key, data) => `${key}${JSON.stringify(data)}`}};
  globalThis.ui = {notifications: {warn: message => warnings.push(message)}};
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
  const keys = ["foundry", "game", "canvas", "Hooks"];
  const saved = Object.fromEntries(keys.map(key => [key, globalThis[key]]));
  t.after(() => { for ( const key of keys ) globalThis[key] = saved[key]; });
  const renders = [];
  globalThis.foundry = {applications: {api: {HandlebarsApplicationMixin: base => base,
    ApplicationV2: class { rendered = false; async render() { renders.push(1); this.rendered = true; } async close() {} }}}};
  const handlers = {};
  globalThis.Hooks = {on: (name, fn) => { (handlers[name] ??= []).push(fn); }};
  const hero = {uuid: "Actor.hero", isOwner: true};
  const scene = {id: "viewed"};
  globalThis.canvas = {scene, tokens: {controlled: [{actor: hero, document: {id: "t1", actor: hero}}]}};
  globalThis.game = {user: {targets: []}};
  const {registerActionBar} = await import("../module/applications/action-bar.mjs");
  const settle = (ms=80) => new Promise(resolve => setTimeout(resolve, ms));
  registerActionBar();
  await settle();
  const rendersAfter = async (token, changes, hook="updateToken", ms=80) => {
    const before = renders.length;
    for ( const fn of handlers[hook] ) fn(token, changes);
    await settle(ms);
    return renders.length - before;
  };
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
  assert.equal(await rendersAfter({statuses: new Set(["dead"]), parent: {uuid: "Actor.foe"}}, {}, "createActiveEffect"), 1, "a foe dying");
  assert.equal(await rendersAfter({statuses: new Set(["prone"]), parent: {uuid: "Actor.foe"}}, {}, "createActiveEffect"), 0,
    "another creature's other effect");
  assert.equal(await rendersAfter({...torch, parent: {id: "other"}}, {}, "createToken"), 0, "a lit Token on another Scene");
  const summoned = controller => ({actor: {system: {companion: {controllers: [controller]}}}, parent: scene});
  assert.equal(await rendersAfter(summoned("Actor.hero"), {}, "createToken"), 1, "a creature it controls arriving (its paid Actions)");
  assert.equal(await rendersAfter(summoned("Actor.hero"), {}, "deleteToken"), 1, "a creature it controls leaving");
  // Another's summon refreshes it too: any Token appearing on its Scene may change Hide's cover (Q118 (b) default).
  assert.equal(await rendersAfter(summoned("Actor.other"), {}, "createToken"), 1, "another's summon");
  // A new summon's controllers (and a Player's ownership of it) are set after its Token, on its Actor; so is a hand-over.
  assert.equal(await rendersAfter({uuid: "Actor.wolf"}, {system: {companion: {controllers: ["Actor.hero"]}}}, "updateActor"), 1,
    "a creature's controllers set");
  assert.equal(await rendersAfter({uuid: "Actor.boat"}, {system: {aboard: [{actorUuid: "Actor.hero", role: "crew"}]}}, "updateActor"), 1,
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

test("a controller's bar lists the Actions its summons take at its cost; a summon's own bar leaves them out (Q99 (h))", async t => {
  const keys = ["foundry", "game", "canvas", "Hooks", "CONFIG"];
  const saved = Object.fromEntries(keys.map(key => [key, globalThis[key]]));
  t.after(() => { for ( const key of keys ) globalThis[key] = saved[key]; });
  globalThis.foundry = {utils: {escapeHTML: text => text}, applications: {api: {HandlebarsApplicationMixin: base => base,
    ApplicationV2: class { rendered = false; async render() {} async close() {} }}}};
  globalThis.Hooks = {on: () => {}};
  globalThis.CONFIG = {WILDPATH: {CONDITIONS: {}}};
  globalThis.game = {user: {targets: []}, i18n: {localize: key => key, format: key => key}};
  const withGet = items => Object.assign(items, {get: id => items.find(item => item.id === id)});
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
  const keys = ["foundry", "game", "canvas", "Hooks", "CONFIG"];
  const saved = Object.fromEntries(keys.map(key => [key, globalThis[key]]));
  t.after(() => { for ( const key of keys ) globalThis[key] = saved[key]; });
  globalThis.foundry = {utils: {escapeHTML: text => text}, applications: {api: {HandlebarsApplicationMixin: base => base,
    ApplicationV2: class { rendered = false; async render() {} async close() {} }}}};
  globalThis.Hooks = {on: () => {}};
  globalThis.CONFIG = {WILDPATH: {CONDITIONS: {}}};
  globalThis.game = {user: {targets: []}, i18n: {localize: key => key, format: key => key}};
  const withGet = items => Object.assign(items, {get: id => items.find(item => item.id === id)});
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
  const keys = ["foundry", "game", "canvas", "Hooks", "CONFIG"];
  const saved = Object.fromEntries(keys.map(key => [key, globalThis[key]]));
  t.after(() => { for ( const key of keys ) globalThis[key] = saved[key]; });
  globalThis.foundry = {utils: {escapeHTML: text => text}, applications: {api: {HandlebarsApplicationMixin: base => base,
    ApplicationV2: class { rendered = false; async render() {} async close() {} }}}};
  globalThis.Hooks = {on: () => {}};
  globalThis.CONFIG = {WILDPATH: {CONDITIONS: {paralyzed: {id: "paralyzed", name: "Paralyzed", img: ""}}}};
  const ogre = {id: "ogre", uuid: "Actor.ogre", effects: [], getDamageProfile: () => ({immunities: [], resistances: [], vulnerabilities: []}),
    getConditionImmunities: () => ["paralyzed"]};
  globalThis.game = {user: {isGM: true, targets: [{document: {id: "o", name: "Ogre", actor: ogre}}]},
    i18n: {localize: key => key, format: (key, data) => `${key}${JSON.stringify(data)}`, has: () => false}};
  globalThis.canvas = {tokens: {controlled: [], placeables: []}};
  const withGet = items => Object.assign(items, {get: id => items.find(item => item.id === id)});
  const item = (id, definition) => ({id, type: "action", name: id, system: {getActivationCost: () => ({allOf: [{capability: "action", amount: 1}]}),
    definition: {costs: {allOf: [{capability: "action", amount: 1}]}, ...definition}}});
  const system = creature().system;
  const hero = {uuid: "Actor.hero", name: "Hero", isOwner: true, effects: [], system, toObject: () => ({system}), items: withGet([
    item("strike", {damage: [{formula: "1d8", type: "slashing"}]}), item("hold", {effects: [{type: "condition", conditionId: "paralyzed"}]}),
    item("look", {})])};
  const {WildPathActionBar} = await import("../module/applications/action-bar.mjs");
  const bar = new WildPathActionBar();
  bar.actor = hero;
  const actions = (await bar._prepareContext()).groups.flatMap(group => group.actions);
  assert.deepEqual(actions.filter(action => ["strike", "hold", "look"].includes(action.id)).map(action => [action.id, Boolean(action.known)]),
    [["strike", true], ["hold", true], ["look", false]]);
  assert.match(actions.find(action => action.id === "hold").known, /Ogre/u);
});

test("a pack's free Move is on its caster's bar, enabled once the caster has moved on its own turn, once (Q33)", async t => {
  const keys = ["foundry", "game", "canvas", "Hooks", "CONFIG"];
  const saved = Object.fromEntries(keys.map(key => [key, globalThis[key]]));
  t.after(() => { for ( const key of keys ) globalThis[key] = saved[key]; });
  globalThis.foundry = {utils: {escapeHTML: text => text}, applications: {api: {HandlebarsApplicationMixin: base => base,
    ApplicationV2: class { rendered = false; async render() {} async close() {} }}}};
  globalThis.Hooks = {on: () => {}};
  globalThis.CONFIG = {WILDPATH: {CONDITIONS: {}}};
  const withGet = items => Object.assign(items, {get: id => items.find(item => item.id === id)});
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
  const {readdirSync, readFileSync} = await import("node:fs");
  const {forbiddingRule} = await import("../module/helpers/rule-elements.mjs");
  const read = prefix => JSON.parse(readFileSync(`packs/_source/srd-items/${readdirSync("packs/_source/srd-items")
    .find(file => file.startsWith(prefix))}`, "utf8"));
  const silenced = [{ruleElements: [{schemaVersion: 1, id: "silenced", type: "Forbid", data: {actions: {tagsAny: ["component:verbal"]}}}],
    source: {name: "Silenced"}}];
  const caster = (points) => {
    const fireball = {...read("fireball-phb"), id: "fireball"};
    const actor = {name: "Sorcerer", items: [fireball, read("subtle-spell-phbmmo")], effects: [], system: {resources: {action: {value: 1, max: 1},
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
  const {readdirSync, readFileSync} = await import("node:fs");
  const {forbiddingRule} = await import("../module/helpers/rule-elements.mjs");
  const read = prefix => JSON.parse(readFileSync(`packs/_source/srd-items/${readdirSync("packs/_source/srd-items")
    .find(file => file.startsWith(prefix))}`, "utf8"));
  const surged = [{ruleElements: read("action-surge-7i7o0v1dci9zx000").system.definition.effects[0].ruleElements, source: {name: "Action Surge"}}];
  const caster = (points, bonus=1) => {
    const fireball = {...read("fireball-phb"), id: "fireball"};
    const actor = {name: "Sorcerer", items: [fireball, read("quickened-spell-phbmmo")], effects: [], system: {resources: {action: {value: 1, max: 1},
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

test("a group folded in this browser stays folded over a redraw, and unfolding it is remembered too", async t => {
  const keys = ["foundry", "game", "canvas", "Hooks", "CONFIG", "document"];
  const saved = Object.fromEntries(keys.map(key => [key, globalThis[key]]));
  t.after(() => { for ( const key of keys ) globalThis[key] = saved[key]; });
  globalThis.foundry = {utils: {escapeHTML: text => text}, applications: {api: {HandlebarsApplicationMixin: base => base,
    ApplicationV2: class {}}}};
  let folded = [];
  let rules = "2024";
  const writes = [];
  const settings = {get: (_scope, key) => ((key === "foldedBarGroups") ? folded : ((key === "rulesVersion") ? rules : null)),
    set: async (_scope, key, value) => { writes.push(value); folded = value; }};
  globalThis.game = {user: {targets: []}, settings, i18n: {localize: key => key, format: key => key}};
  globalThis.canvas = {tokens: {controlled: [], placeables: []}};
  globalThis.CONFIG = {WILDPATH: {CONDITIONS: {}}};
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
  const keys = ["foundry", "game", "canvas", "Hooks", "CONFIG"];
  const saved = Object.fromEntries(keys.map(key => [key, globalThis[key]]));
  t.after(() => { for ( const key of keys ) globalThis[key] = saved[key]; });
  globalThis.foundry = {utils: {escapeHTML: text => text}, applications: {api: {HandlebarsApplicationMixin: base => base, ApplicationV2: class {}}}};
  globalThis.game = {user: {targets: []}, i18n: {localize: key => key, format: key => key}};
  globalThis.canvas = {tokens: {controlled: [], placeables: []}};
  globalThis.CONFIG = {WILDPATH: {CONDITIONS: {}}};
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

test("the bar has End Turn on its creature's own turn only, and it is the turn order's button, question and all", async t => {
  const keys = ["foundry", "game", "canvas", "Hooks", "CONFIG", "document"];
  const saved = Object.fromEntries(keys.map(key => [key, globalThis[key]]));
  t.after(() => { for ( const key of keys ) globalThis[key] = saved[key]; });
  t.mock.timers.enable({apis: ["setTimeout"]});
  let bar = null;
  let draws = 0;
  globalThis.foundry = {utils: {escapeHTML: text => text}, applications: {api: {HandlebarsApplicationMixin: base => base,
    ApplicationV2: class { rendered = false; async render() { bar = this; draws++; this.shown = await this._prepareContext(); } async close() {} }}}};
  const hooks = {};
  globalThis.Hooks = {on: (name, callback) => { (hooks[name] ??= []).push(callback); }};
  globalThis.CONFIG = {WILDPATH: {CONDITIONS: {}}};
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

test("an item's name with angle brackets is escaped in the bar's tooltips, and plain on its button", async t => {
  const keys = ["foundry", "game", "canvas", "Hooks", "CONFIG"];
  const saved = Object.fromEntries(keys.map(key => [key, globalThis[key]]));
  t.after(() => { for ( const key of keys ) globalThis[key] = saved[key]; });
  const escapeHTML = text => String(text).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  globalThis.foundry = {utils: {escapeHTML}, applications: {api: {HandlebarsApplicationMixin: base => base, ApplicationV2: class {}}}};
  globalThis.Hooks = {on: () => {}};
  globalThis.CONFIG = {WILDPATH: {CONDITIONS: {}}};
  globalThis.canvas = {tokens: {controlled: [], placeables: []}};
  globalThis.game = {user: {targets: []}, i18n: {localize: key => key, format: key => key}};
  const vial = {id: "vial", type: "gear", name: "Vial <red>", system: {active: false}};
  const items = [action("Flask <full>", "action"), {...action("Sip", "action"), flags: {wildpath: {grantedBy: "vial"}}}, vial];
  const {WildPathActionBar} = await import("../module/applications/action-bar.mjs?names");
  const bar = new WildPathActionBar();
  bar.actor = {...creature(), uuid: "Actor.hero", items: Object.assign(items, {get: id => items.find(item => item.id === id)})};
  bar.actor.effects = [{id: "e", name: "Flask <full>", img: "flask.svg", flags: {wildpath: {conditionEffect: {conditionId: "flask"}}}}];
  const context = await bar._prepareContext();
  assert.deepEqual(context.conditions.map(({name, tooltipName}) => [name, tooltipName]), [["Flask <full>", "Flask &lt;full&gt;"]]);
  const actions = context.groups.flatMap(group => group.actions);
  const [flask, sip] = ["Flask <full>", "Sip"].map(id => actions.find(entry => entry.id === id));
  assert.deepEqual([flask.label, flask.tooltipName], ["Flask <full>", "Flask &lt;full&gt;"]);
  assert.deepEqual(sip.reason, {key: "WILDPATH.ACTIONBAR.Reason.ItemNotReady", name: "Vial &lt;red&gt;", by: ""});
  const template = readFileSync(new URL("../templates/hud/action-bar.hbs", import.meta.url), "utf8");
  assert.doesNotMatch(template, /data-tooltip="(?:\{\{action\.label|[^"]*condition\.name)/u);
});
