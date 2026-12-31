import {test} from "node:test";
import assert from "node:assert/strict";
import {barredComponentsOf, burnsOil, censusNotes, convertActor, convertItem, foldAppliedEnchantments, holderTurnDamageOf,
  ignoredResistanceOf, alliesWithin, maximizesAgainstObjects, SILENT_NOTE, wearOf, corrosiveRule, riposteAnswer, convertProgression, equipmentGold} from "../scripts/content/dnd5e-to-wildpath.mjs";
import {assertReads, SRD, activity} from "./fixtures/converter-reads.mjs";
import {validateActionDefinition} from "../module/helpers/action-definitions.mjs";
import {conditionImmunitiesFromRuleElements, forbiddingRule} from "../module/helpers/rule-elements.mjs";
import {evaluatePredicate} from "../module/helpers/predicates.mjs";
import {ruleIssues} from "../module/helpers/rule-builder.mjs";
import {poolOptions} from "../module/helpers/level-up.mjs";
import {noteReason, realGapNotes} from "../module/helpers/conversion-notes.mjs";
import {packed, srdItem, packDocuments} from "./fixtures/packed.mjs";
import {resolveActionConfiguration} from "../module/helpers/action-configuration.mjs";
import {srdItemUuids} from "../scripts/content/module-conversion.mjs";
import * as fs from "node:fs";

// Synthetic documents in dnd5e 6.x's shape (mechanics only), not copies of its compendium. Identifiers name the converter
// rows they exercise.
const passive = (type, data={}) => activity(type, {activation: {type: "", override: false}, ...data});
const doc = (type, name, identifier, system={}, effects=[]) => ({_id: `${identifier.replace(/-/g, "")}`.padEnd(16, "0").slice(0, 16), name, type,
  img: "icons/svg/item-bag.svg", effects, system: {source: SRD, identifier, description: {value: ""}, properties: [], ...system}});
const actions = result => result.items.filter(item => item.type === "action");
const valid = item => assert.equal(validateActionDefinition(item.system.definition).ok, true, item.name);

test("uses that only tell the table something are narrative by their dnd5e names", () => {
  const wight = convertItem(doc("feat", "Life Drain", "life-drain", {description: {value: "<p>A Humanoid slain rises 24 hours later as a Zombie; its Hit Points drop.</p>"},
    activities: {a: passive("summon", {name: "Zombie Rises"}), b: passive("utility", {name: "Damage Rope", _id: "actrope"})}}));
  assert.deepEqual(wight.notes, ["\"Zombie Rises\" is passive or triggered (narrative): not automated",
    "\"Damage Rope\" is passive or triggered (narrative): not automated"]);
  assert.deepEqual(realGapNotes(wight.notes), [], "informational: nothing to automate");
});

test("a spell done by hand says how far it reaches (Passwall)", () => {
  assert.deepEqual(srdItem("passwall-phbsplPasswall00").system.definition.range, {type: "ranged", normal: {value: 30, unit: "ft"}});
  const [knock] = actions(convertItem(doc("spell", "Test Opening", "test-opening", {level: 2, range: {value: "60", units: "ft"}, activities: {a: activity("utility")}})));
  assert.deepEqual(knock.system.definition.range, {type: "ranged", normal: {value: 60, unit: "ft"}});
});

test("a Shield that names no armor value is a Shield's +2, with its magic bonus", () => {
  const shield = convertItem(doc("equipment", "Shield, +1, +2, or +3", "shield-1-2-or-3", {type: {value: "shield"}, armor: {value: null}}));
  assert.deepEqual(shield.items[0].system.ruleElements, [{schemaVersion: 1, id: "shield-1-2-or-3", type: "Modifier",
    data: {domains: ["defense.ac"], modifierType: "untyped", value: 2}}]);
  assert.deepEqual(shield.notes, []);
  const magic = convertItem(doc("equipment", "Test Shield", "test-shield", {type: {value: "shield"}, armor: {value: null, magicalBonus: 1}}));
  assert.equal(magic.items[0].system.ruleElements[0].data.value, 3);
  const plate = convertItem(doc("equipment", "Armor, +1", "armor-1", {type: {value: "heavy"}, armor: {value: null}}));
  assert.deepEqual(plate.notes, ["armor: of any kind; give it its armor's AC by hand"], "armor of another kind still needs its base");
});

test("a check whose DC the GM sets is its skill, chosen and checked when used (Search's shape); Thieves' Tools as Sleight of Hand", () => {
  const hands = convertItem(doc("feat", "Fast Hands", "fast-hands", {activities: {
    a: activity("check", {name: "Sleight of Hand", activation: {type: "bonus"}, check: {dc: {calculation: "", formula: ""}, associated: ["slt"], ability: ""}}),
    b: activity("check", {_id: "acttools", name: "Thieves' Tools", activation: {type: "bonus"},
      check: {dc: {calculation: "", formula: ""}, associated: ["thief"], ability: "dex"}})}}));
  const [sleight, tools] = actions(hands);
  assert.deepEqual(sleight.system.definition.metadata, {test: {skills: ["sleight-of-hand"]}});
  assert.deepEqual(tools.system.definition.metadata, {test: {skills: ["sleight-of-hand"]}});
  assert.deepEqual(sleight.system.definition.costs, {allOf: [{capability: "bonus-action", amount: 1}]});
  assert.equal(sleight.system.definition.check, undefined);
  assert.deepEqual(hands.notes, []);
  sleight.system.definition.label = sleight.name;
  valid(sleight);
  // A tool check with no skill to stand for it, and no DC, is still noted.
  const forge = convertItem(doc("feat", "Forge", "forge", {activities: {a: activity("check", {check: {dc: {formula: ""}, associated: ["smith"], ability: ""}})}}));
  assert.ok(forge.notes.some(note => note.startsWith("check: ")));
});

test("a passive check its text frees a held creature with is the hold's escape; one its user takes an action for stays its own", () => {
  const check = (data) => ({check: {dc: {calculation: "", formula: "15"}, associated: ["ath"], ability: "str"}, ...data});
  const bands = convertItem(doc("equipment", "Test Bands", "test-bands", {description: {value: "<p>A creature can take an action to make "
    + "a DC 15 Strength (Athletics) check to break the bands. On a successful check, the item is destroyed.</p>"}, activities: {
    a: passive("check", check({name: "Break Check"})), b: activity("check", check({_id: "actclimb", name: "Climb Out"}))}}));
  assert.deepEqual(actions(bands).map(item => item.name), ["Test Bands (Climb Out)"]);
});

test("a 2014 spell link casts its 2024 SRD spell (a Rod of Alertness's Detect Evil and Good)", () => {
  const detect = doc("spell", "Detect Evil and Good", "detect-evil-and-good", {level: 1, preparation: {mode: "prepared"},
    activities: {a: activity("utility")}});
  detect._id = "phbsplDetectEvil";
  const rod = convertItem(doc("equipment", "Rod of Alertness", "rod-of-alertness", {type: {value: "rod"}, activities: {
    a: activity("cast", {spell: {uuid: "Compendium.dnd5e.spells.Item.Mzh95utKDPIrjiH8", level: 1}})}}), {spells: {phbsplDetectEvil: detect}});
  assert.ok(actions(rod).some(item => item.name === "Rod of Alertness: Detect Evil and Good"));
  assert.equal(rod.notes.some(note => note.startsWith("cast: its spell was not found")), false);
});

test("a part of a licensed stat block dnd5e leaves without a license of its own is the stat block's (a Deva's Divine Aid)", () => {
  const aid = {...doc("feat", "Divine Aid", "divine-aid", {activities: {a: activity("utility", {activation: {type: "bonus"}})}}),
    _id: "divineAid0000001"};
  aid.system.source = {rules: "2024"};
  const deva = {_id: "deva000000000001", name: "Deva", type: "npc", items: [aid], system: {source: SRD, details: {cr: 10},
    abilities: {}, attributes: {hp: {max: 229}, movement: {walk: "30"}, ac: {calc: "natural", flat: 17}}, traits: {size: "med"}}};
  const {actor, notes} = convertActor(deva);
  assert.ok(actor.items.some(item => item.name === "Divine Aid"));
  assert.equal(notes.some(note => note.includes("not SRD 5.2")), false);
  assert.equal(actor.items.find(item => item.name === "Divine Aid").flags.wildpath.source.license, "CC-BY-4.0");
  // The dnd5e documents it holds, for the census to count a feature kept on its own on it: its own id and its source's.
  assert.deepEqual(convertActor({...deva, items: [{...aid, _stats: {compendiumSource: "Compendium.dnd5e.monsterfeatures.Item.mmDivineAid000"}}]}).holds,
    ["divineAid0000001", "mmDivineAid000"]);
  // Not one with rules of another edition.
  const old = {...aid, system: {...aid.system, source: {rules: "2014"}}};
  assert.ok(convertActor({...deva, items: [old]}).notes.some(note => note.includes("not SRD 5.2")));
});

test("Starry Wisp's Illuminated: Dim Light 10 feet, and no benefit from Invisible (an immune condition is suppressed)", () => {
  const wisp = convertItem(doc("spell", "Starry Wisp", "starry-wisp", {level: 0, preparation: {mode: "always"}, range: {value: "60", units: "ft"},
    target: {affects: {count: "1", type: "creature"}, template: {}}, activities: {a: activity("attack", {attack: {type: {value: "ranged"}},
      effects: [{_id: "illuminated"}], damage: {parts: [{number: 1, denomination: 8, types: ["radiant"], scaling: {mode: "whole"}}]}})}},
  [{_id: "illuminated", name: "Illuminated", statuses: [], duration: {units: "seconds", expiry: "sourceEnd"}}]));
  const [effect] = actions(wisp)[0].system.definition.effects;
  assert.deepEqual(effect.duration, {value: 1, units: "rounds", expiry: "sourceTurnEnd"});
  assert.deepEqual(effect.ruleElements.map(rule => [rule.type, rule.data]), [["GrantLight", {bright: 0, dim: 10}],
    ["ConditionImmunity", {conditions: ["invisible"]}]]);
  assert.deepEqual(conditionImmunitiesFromRuleElements([{ruleElements: effect.ruleElements}]), ["invisible"]);
  assert.deepEqual(wisp.notes, []);
});

test("an effect with no status whose text names the condition it gives is that condition (a Poisoned Needle's)", () => {
  const needle = convertItem(doc("equipment", "Poisoned Needle", "poisoned-needle", {description: {value: "<p>The creature makes a DC 11 "
    + "Constitution saving throw. On a failed save, the creature takes 5 (1d10) Poison damage and has the &amp;Reference[Poisoned apply=false] "
    + "condition for 1 hour.</p>"}, activities: {a: passive("save", {name: "Trigger (1-4)", effects: [{_id: "needle", onSave: false}],
    save: {ability: "con", dc: {calculation: "", formula: "11"}}, damage: {onSave: "half", parts: [{number: 1, denomination: 10, types: ["poison"]}]}})}},
  [{_id: "needle", name: "Poisoned Needle", statuses: [], duration: {value: 3600, units: "seconds"}}]));
  const sprung = actions(needle)[0].system.definition.area.persistence.triggers[0].action;
  assert.deepEqual(sprung.effects, [{id: "effect-1", type: "condition", conditionId: "poisoned", saveOutcomePolicy: "failure",
    duration: {value: 3600, units: "seconds"}}]);
  assert.equal(needle.notes.some(note => note.includes("marks its creature")), false);
});

test("uses dnd5e leaves without an activation: by hand (a Bag of Beans' Utilize, a Skull's free summon), a potion's Use Poison, a Candle's Light", () => {
  const beans = convertItem(doc("equipment", "Bag of Beans", "bag-of-beans", {uses: {max: "10", recovery: []}, activities: {
    a: activity("save", {name: "Dump Beans", activation: {type: "special"}, range: {units: "self"}, target: {template: {type: "sphere", size: "10"}, affects: {}},
      save: {ability: "dex", dc: {formula: "15"}}, damage: {onSave: "half", parts: [{number: 5, denomination: 4, types: ["force"]}]},
      consumption: {targets: [{type: "itemUses", value: "1"}]}})}}));
  const dump = actions(beans)[0].system.definition;
  assert.deepEqual(dump.costs.allOf[0], {capability: "action", amount: 1});
  assert.equal(dump.save.dc.value, 15);
  const skull = convertItem(doc("consumable", "Skull", "skull", {type: {value: "trinket"}, activities: {a: passive("summon", {name: "Card Effect",
    profiles: [{count: "1", uuid: "Compendium.dnd5e.actors24.Actor.dmgAvatarofDeath"}]})}}),
  {creatures: {dmgAvatarofDeath: "Compendium.wildpath.srd-creatures.Actor.dmgAvatarofDeath"}});
  const summon = actions(skull)[0].system.definition;
  assert.deepEqual([summon.costs, summon.summon.actorRef], [{allOf: []}, "Compendium.wildpath.srd-creatures.Actor.dmgAvatarofDeath"]);
  assert.deepEqual(skull.notes, []);
  const serum = convertItem(doc("consumable", "Truth Serum", "truth-serum", {type: {value: "potion"}, activities: {a: passive("save", {name: "Use Poison",
    save: {ability: "con", dc: {formula: "10"}}, effects: [{_id: "poisoned"}]})}}, [{_id: "poisoned", name: "Poisoned", statuses: ["poisoned"]}]));
  const use = actions(serum)[0].system.definition;
  assert.deepEqual([use.costs.allOf[0], use.range, use.targeting.type], [{capability: "action", amount: 1},
    {type: "ranged", normal: {value: 5, unit: "ft"}}, "single"]);
  const candle = convertItem(doc("consumable", "Candle", "candle", {type: {value: "trinket"}, activities: {a: passive("utility", {name: "Light"})}}));
  const lit = actions(candle)[0].system.definition;
  assert.deepEqual(lit.costs.allOf[0], {capability: "bonus-action", amount: 1});
  assert.deepEqual(lit.effects[0].ruleElements[0].data, {bright: 5, dim: 10});
  assert.deepEqual(candle.notes, []);
});

test("Deck of Many Things cards are Actions their gear brings, spending the card's one use; Freeze is its feature's own Trigger", () => {
  const card = identifier => convertItem(doc("consumable", identifier, identifier, {type: {value: "trinket"}, uses: {max: "1", recovery: []},
    activities: {a: passive("utility", {name: "Card Effect", consumption: {targets: [{type: "itemUses", value: "1"}]}})}}));
  const fool = card("fool");
  const [gear, action] = fool.items;
  assert.equal(gear.type, "gear");
  assert.deepEqual(gear.flags.wildpath.grants, [action._id], "the card brings its Action");
  assert.deepEqual(action.system.definition.costs, {allOf: [{capability: "fool", amount: 1}]}, "drawn once: it spends its use");
  assert.deepEqual(action.system.ruleElements.find(rule => rule.type === "GrantResource").data.maximum, {type: "constant", value: 1});
  assert.deepEqual(action.system.definition.effects[0].duration, {value: 72, units: "hours"});
  assert.deepEqual(action.system.definition.effects[0].ruleElements[0].data, {domains: ["attack", "check", "save"], mode: "disadvantage"});
  assert.deepEqual(fool.notes, []);
  assert.equal(actions(card("euryale"))[0].system.definition.effects[0].ruleElements[0].data.value, -2);
  assert.deepEqual(actions(card("sun"))[0].system.definition.costs, {allOf: [{capability: "sun", amount: 1}]});
  const dawn = actions(card("sun"))[0].system.definition.effects[0].ruleElements[0].data;
  assert.deepEqual([dawn.event, dawn.action.healing[0].healingType, dawn.action.healing[0].expression.value], ["rest.completed", "temporary", 10]);
  for ( const item of [action, actions(card("sun"))[0]] ) valid(item);

  const freeze = convertItem(doc("feat", "Freeze", "freeze", {activities: {a: activity("utility", {name: "Use", activation: {type: "special"}})}}));
  assert.deepEqual(freeze.items.map(item => item.type), ["feature"], "no clickable Action: a free reaction is its feature's Trigger");
  const trigger = freeze.items[0].system.ruleElements.find(rule => rule.type === "Trigger").data;
  assert.deepEqual([trigger.policy, trigger.match.tagsAll, trigger.action.effects[0].ruleElements[0].data.value], ["always", ["damage:cold"], -20]);
  assert.deepEqual(freeze.notes, []);
});

test("a talisman burns its holder at the end of its turn by creature type; a Robe of Eyes blinds its wearer when Light is cast on it", () => {
  const talisman = convertItem(doc("equipment", "Talisman of Pure Good", "talisman-of-pure-good", {type: {value: "wondrous"}, activities: {
    a: passive("damage", {name: "Fiend and Undead Damage", target: {affects: {count: "1", type: "creature"}, template: {}},
      damage: {parts: [{number: 8, denomination: 6, types: ["radiant"]}]}})}}));
  const [burn] = talisman.items[0].system.ruleElements;
  assert.deepEqual([burn.type, burn.data.event, burn.data.action.damage[0].damageType, burn.data.action.targeting], ["Trigger", "turn.ended",
    "radiant", {type: "self"}]);
  const of = type => ({actor: {system: {details: {type}}}});
  assert.equal(evaluatePredicate(burn.data.predicate, of("undead")).ok, true);
  assert.equal(evaluatePredicate(burn.data.predicate, of("humanoid")).ok, false);
  assert.deepEqual(talisman.notes, []);

  const robe = convertItem(doc("equipment", "Robe of Eyes", "robe-of-eyes", {type: {value: "wondrous"}, activities: {
    a: passive("save", {name: "Light Save", save: {ability: "con", dc: {formula: "11"}}}),
    b: passive("save", {_id: "actdaylight", name: "Daylight Save", save: {ability: "con", dc: {formula: "15"}}})}}));
  const [light, daylight, own] = robe.items[0].system.ruleElements;
  assert.deepEqual([light.data.kind, light.data.policy, light.data.match.tagsAll], ["reaction", "always", ["spell:light"]]);
  assert.deepEqual(light.data.action.effects[0].metadata.repeatSave, {timing: "turnEnd", ability: "fortitude", dc: 11});
  // Daylight's area placed within 5 feet of its wearer (toArea, wave E B14), whoever it targets.
  assert.deepEqual([daylight.data.match, daylight.data.triggerPredicate, daylight.data.action.effects[0].metadata.repeatSave.dc],
    [{phase: "interrupt", tagsAll: ["spell:daylight"]}, {atMost: {path: "toArea.{self}.distance", value: 5}}, 15]);
  // Its wearer's own Daylight within 5 feet too: a creature reacts to its own Action through `sourceTokenId: "{self}"`.
  assert.deepEqual([own.id, own.data.match, own.data.triggerPredicate, own.data.action.effects[0].metadata.repeatSave.dc],
    ["robe-of-eyes-daylight-own", {phase: "interrupt", sourceTokenId: "{self}", tagsAll: ["spell:daylight"]},
      {atMost: {path: "toArea.{self}.distance", value: 5}}, 15]);
  assert.equal(robe.items[0].system.ruleElements.length, 3);
  assert.deepEqual(robe.notes, [], "Daylight's 5 feet is automated, its wearer's own cast included");
});

test("a swallower's damage at the start of each of its turns, which dnd5e leaves without an activation, is its condition's", () => {
  const swallow = convertItem(doc("feat", "Swallow", "swallow", {description: {value: "<p>A swallowed creature has the Restrained condition and "
    + "takes 21 (6d6) Acid damage at the start of each of its turns.</p>"}, activities: {
    a: activity("save", {save: {ability: "dex", dc: {formula: "20"}}, effects: [{_id: "held", onSave: false}], damage: {parts: []}}),
    b: passive("damage", {_id: "actturn", name: "Damage: Swallowed", damage: {parts: [{number: 6, denomination: 6, types: ["acid"]}]}})}},
  [{_id: "held", name: "Restrained", statuses: ["restrained"]}]));
  assert.equal(actions(swallow).length, 1, "the later damage is no Action");
  const turn = actions(swallow)[0].system.definition.effects.find(effect => effect.type === "effect").ruleElements[0].data;
  assert.deepEqual([turn.event, turn.predicate, turn.action.damage[0].damageType], ["turn.started", {hasCondition: "restrained"}, "acid"]);
  assert.deepEqual(swallow.notes, []);
});

test("a lasting area repeats its own passive save (Wall of Thorns' Slashing; Stinking Cloud's start of turn in its fog)", () => {
  const thorns = convertItem(doc("spell", "Wall of Thorns", "wall-of-thorns", {level: 6, preparation: {mode: "prepared"}, properties: ["concentration"],
    duration: {value: "10", units: "minute"}, range: {value: "120", units: "ft"},
    description: {value: "<p>The first time a creature enters a space in the wall on a turn or ends its turn there, it makes a Dexterity saving throw. "
      + "A creature makes this save only once per turn.</p>"},
    activities: {a: activity("save", {name: "Create Wall", target: {template: {type: "wall", size: "60", width: "5", height: "10"}, affects: {}},
      save: {ability: "dex", dc: {calculation: "spellcasting"}}, damage: {onSave: "half", parts: [{number: 7, denomination: 8, types: ["piercing"]}]}}),
    b: passive("save", {_id: "acttraverse", name: "Traversal Save", save: {ability: "dex", dc: {calculation: "spellcasting"}},
      damage: {onSave: "half", parts: [{number: 7, denomination: 8, types: ["slashing"]}]}})}}));
  const [wall] = actions(thorns);
  const [trigger, ...rest] = wall.system.definition.area.persistence.triggers;
  assert.deepEqual([trigger.on, trigger.once, rest, wall.system.definition.area.persistence.oncePerTurn],
    [["area.entered", "turn.ended"], undefined, [], undefined], "\"only once per turn\": one trigger on the area's shared record");
  assert.equal(wall.system.definition.damage[0].damageType, "piercing", "its creation is Piercing");
  assert.equal(trigger.action.damage[0].damageType, "slashing", "its repeat is its Traversal Save's");
  assert.equal(thorns.notes.some(note => note.includes("Traversal Save")), false);

  // Without that limit each is its own trigger: entering on its turn and ending it there hits twice (Wall of Fire), entering
  // "for the first time on a turn" once a turn on its own record, and an entering with no such words every time (Grease).
  const unlimited = text => actions(convertItem(doc("spell", "Wall of Thorns", "wall-of-thorns", {level: 6, preparation: {mode: "prepared"}, properties: ["concentration"], duration: {value: "10", units: "minute"}, range: {value: "120", units: "ft"},
    description: {value: `<p>${text}</p>`},
    activities: {a: activity("save", {name: "Create Wall", target: {template: {type: "wall", size: "60", width: "5", height: "10"}, affects: {}},
      save: {ability: "dex", dc: {calculation: "spellcasting"}}, damage: {onSave: "half", parts: [{number: 7, denomination: 8, types: ["piercing"]}]}}),
    b: passive("save", {_id: "acttraverse", name: "Traversal Save", save: {ability: "dex", dc: {calculation: "spellcasting"}},
      damage: {onSave: "half", parts: [{number: 7, denomination: 8, types: ["slashing"]}]}})}})))[0].system.definition.area.persistence;
  const fire = unlimited("A creature takes the same damage when it enters the wall for the first time on a turn or ends its turn there.");
  assert.deepEqual([fire.oncePerTurn, fire.triggers.map(entry => [entry.on, entry.once, entry.action.damage[0].damageType])],
    [false, [[["area.entered"], "turn", "slashing"], [["turn.ended"], undefined, "slashing"]]]);
  const grease = unlimited("A creature that enters the area or ends its turn there must also succeed on that save or fall Prone.");
  assert.deepEqual([grease.oncePerTurn, grease.triggers.map(entry => [entry.on, entry.once])],
    [false, [[["area.entered"], undefined], [["turn.ended"], undefined]]]);

  const cloud = convertItem(doc("spell", "Stinking Cloud", "stinking-cloud", {level: 3, preparation: {mode: "prepared"}, properties: ["concentration"],
    duration: {value: "1", units: "minute"}, range: {value: "90", units: "ft"},
    description: {value: "<p>The cloud is Heavily Obscured. Each creature that starts its turn in the Sphere must succeed on a Constitution saving throw "
      + "or have the Poisoned condition until the end of the current turn.</p>"},
    activities: {a: activity("utility", {name: "Create Cloud", target: {template: {type: "sphere", size: "20"}, affects: {}}}),
      b: passive("save", {_id: "actstart", name: "Start of Turn Save", save: {ability: "con", dc: {calculation: "spellcasting"}},
        effects: [{_id: "stink", onSave: false}], damage: {parts: []}})}},
  [{_id: "stink", name: "Stinking Poison", statuses: ["poisoned"], duration: {value: 1, units: "turns", expiry: "turnStart"}}]));
  const persistence = actions(cloud)[0].system.definition.area.persistence;
  assert.equal(persistence.obscures, "heavily");
  assert.deepEqual(persistence.triggers[0].on, ["turn.started"]);
  const [poisoned, capped] = persistence.triggers[0].action.effects;
  assert.deepEqual([poisoned.conditionId, capped.ruleElements[0].data], ["poisoned", {resources: ["action", "bonus"], maximum: 0}]);
  assert.deepEqual([poisoned.duration, capped.duration], Array(2).fill({value: 0, units: "turns", expiry: "turnEnd"}), "both \"until the end of the current turn\"");
  assert.deepEqual(cloud.notes.filter(note => !note.startsWith("concentration")), []);
});

// Damage for each stretch moved in a lasting area (Spike Growth's shape): one damage activity, its area Difficult Terrain.
const thorns = text => doc("spell", "Test Thorns", "test-thorns", {level: 2, preparation: {mode: "prepared"},
  properties: ["concentration"], duration: {value: "10", units: "minute"}, range: {value: "150", units: "ft"},
  target: {template: {type: "sphere", size: "20"}, affects: {type: "creature"}},
  description: {value: `<p>The area becomes Difficult Terrain for the duration. ${text}</p>`},
  activities: {a: activity("damage", {consumption: {targets: [], spellSlot: true},
    damage: {parts: [{number: 2, denomination: 4, types: ["piercing"], scaling: {mode: "", number: 1}}]}})}});

test("an area that hurts for every 5 feet moved in it repeats its damage per distance on each step, and its cast hurts nobody", () => {
  const converted = convertItem(thorns("When a creature moves into or within the area, it takes 2d4 Piercing damage for every 5 feet it travels."));
  const [cast] = actions(converted);
  valid(cast);
  const {damage, area} = cast.system.definition;
  assert.equal(damage, undefined, "casting only makes the area: a creature already in it takes nothing yet");
  assert.deepEqual([area.persistence.difficultTerrain, area.persistence.triggers.map(({on, per}) => [on, per])],
    [{types: []}, [[["area.moved"], 5]]]);
  const [{action}] = area.persistence.triggers;
  assert.deepEqual(action.damage.map(part => [part.expression, part.damageType]), [[{type: "dice", number: 2, faces: 4}, "piercing"]]);
  assert.equal(action.save, undefined);
  // Other wording ("for every 5 feet traveled" as it is shunted out of an object) is no area's distance damage.
  const shunted = actions(convertItem(thorns("If it ends its turn inside an object, it is shunted out and takes 1d10 Force damage for every 5 feet traveled.")))[0];
  assert.deepEqual(shunted.system.definition.area.persistence.triggers, [], "it stays as before");
});

// A utility cast whose area repeats two passive activities, each on its own turn boundary (Hunger of Hadar's shape).
const gateway = ({text, end=null, scaling={mode: "whole", number: 1}}={}) => doc("spell", "Test Gateway", "test-gateway", {level: 3,
  preparation: {mode: "prepared"}, properties: ["concentration"], duration: {value: "1", units: "minute"}, range: {value: "150", units: "ft"},
  target: {template: {type: "sphere", size: "20"}, affects: {}},
  description: {value: text ?? "<p>The Sphere is Difficult Terrain, and its noises can be heard 30 feet away. Any creature that starts its turn in "
    + "the area takes 2d6 Cold damage. Any creature that ends its turn there must succeed on a Dexterity saving throw or take 2d6 Acid damage. "
    + "The Cold or Acid damage (your choice) increases by 1d6 for each spell slot level above 3.</p>"},
  activities: {a: activity("utility", {name: "Open Gateway"}),
    b: passive("damage", {_id: "actstart", name: "Start of Turn Damage", consumption: {targets: [], spellSlot: false},
      damage: {parts: [{number: 2, denomination: 6, types: ["cold"], scaling}]}}),
    c: end ?? passive("save", {_id: "actend", name: "End of Turn Save", consumption: {targets: [], spellSlot: false},
      save: {ability: "dex", dc: {calculation: "spellcasting"}}, damage: {onSave: "none", parts: [{number: 2, denomination: 6, types: ["acid"], scaling}]}})}});

test("a lasting area repeats each of several passive activities on its own turn boundary, and a higher slot scales the one chosen", () => {
  const converted = convertItem(gateway());
  const [cast] = actions(converted);
  valid(cast);
  const {targeting, area, configuration} = cast.system.definition;
  assert.deepEqual([targeting, area.shape, area.size.value], [{type: "area"}, "radial", 20], "the utility is placed by its template");
  const {persistence} = area;
  // Each boundary comes once a turn; sharing once per turn would let the start of a turn spend the end's.
  assert.deepEqual([persistence.oncePerTurn, persistence.difficultTerrain, persistence.triggers.map(trigger => trigger.on)],
    [false, {types: []}, [["turn.started"], ["turn.ended"]]], "a \"can\" after Difficult Terrain doesn't refuse it");
  const [cold, acid] = persistence.triggers.map(trigger => trigger.action);
  assert.deepEqual([cold.damage[0].damageType, cold.save, acid.damage[0].damageType, acid.save.ability], ["cold", undefined, "acid", "agility"]);
  assert.notEqual(cold.id, acid.id);
  assert.deepEqual(converted.notes, ["area: what else its description says is by hand"]);
  assert.equal(noteReason(converted.notes[0]), "area: what else its text says (by hand)", "not filed as an inert utility");
  const upcast = configuration.find(choice => choice.id === "upcast-damage");
  assert.deepEqual(upcast.options.map(option => [option.id, option.label]), [["cold", "WILDPATH.DAMAGE.Cold"], ["acid", "WILDPATH.DAMAGE.Acid"]]);
  assert.equal(upcast.defaultValue, "cold", "preselected, so a cast at its own level needs no pick");
  const resolved = resolveActionConfiguration({definition: cast.system.definition, actorSystem: {resources: {action: {value: 1, max: 1}},
    pools: [{id: "spell-slot.5", value: 1, max: 1}]}, choices: {"spell-slot": {resourceId: "spell-slot.5"}, "upcast-damage": {optionId: "acid"}}});
  assert.equal(resolved.ok, true, JSON.stringify(resolved.errors));
  const scaled = resolved.configuration.effectiveDefinition.area.persistence.triggers.map(trigger => trigger.action.damage[0].expression.number);
  assert.deepEqual(scaled, [2, 4], "a 5th-level slot: only the Acid gains 2d6");

  // With no choice in its text, a higher slot scales every repeat.
  const both = actions(convertItem(gateway({text: "<p>Any creature that starts its turn in the area takes 2d6 Cold damage. Any creature that "
    + "ends its turn there must succeed on a Dexterity saving throw or take 2d6 Acid damage.</p>"})))[0].system.definition;
  assert.equal(both.configuration.some(choice => choice.id === "upcast-damage"), false);
  assert.deepEqual(both.configuration[0].effects.map(effect => effect.componentIds[0]), ["lasting-1-damage-1", "lasting-2-damage-1"]);

  // Two passive saves one sentence names, with no turn boundary (Symbol's options): no lasting area.
  const glyphs = actions(convertItem(gateway({text: "<p>Each creature in the area makes a Dexterity saving throw or takes 2d6 Cold damage.</p>",
    end: passive("save", {_id: "actend", name: "Other Glyph", save: {ability: "dex", dc: {calculation: "spellcasting"}},
      damage: {parts: [{number: 2, denomination: 6, types: ["cold"]}]}})})))[0].system.definition;
  assert.equal(glyphs.area, undefined);

  assert.equal(persistence.triggers.some(trigger => "once" in trigger), false, "boundaries alone need no record of their own");

  // One that answers entering keeps its own once a turn, so it neither repeats nor cancels the turn end's save.
  const [entering] = actions(convertItem(gateway({text: "<p>Any creature that enters the area for the first time on a turn or starts its turn "
    + "there takes 2d6 Cold damage. Any creature that ends its turn there must succeed on a Dexterity saving throw or take 2d6 Acid damage.</p>"})));
  valid(entering);
  const lasting = entering.system.definition.area.persistence;
  assert.deepEqual([lasting.oncePerTurn, lasting.triggers.map(trigger => [trigger.on, trigger.once])],
    [false, [[["turn.started", "area.entered"], "turn"], [["turn.ended"], undefined]]]);
});

test("a creature casting a spell whose repeats it chooses to scale keeps the slot level the choice reads", () => {
  const spell = {...gateway(), _id: "testGateway00001"};
  const casting = doc("feat", "Test Gateway", "test-gateway-cast", {activities: {a: activity("cast", {consumption: {targets: [], spellSlot: true},
    spell: {uuid: "Compendium.dnd5e.spells24.Item.testGateway00001", level: 5, ability: "cha"}})}});
  const [cast] = actions(convertItem(casting, {spells: {testGateway00001: spell}, creature: {}}));
  valid(cast);
  const slot = cast.system.definition.configuration.find(choice => choice.id === "spell-slot");
  assert.deepEqual([slot.fromCast, slot.options.map(option => option.value)], [true, [5]]);
  const resolved = resolveActionConfiguration({definition: cast.system.definition, actorSystem: {resources: {action: {value: 1, max: 1}}},
    choices: {"spell-slot": {optionId: "level-5"}, "upcast-damage": {optionId: "cold"}}});
  assert.equal(resolved.ok, true, JSON.stringify(resolved.errors));
  assert.deepEqual(resolved.configuration.effectiveDefinition.area.persistence.triggers.map(trigger => trigger.action.damage[0].expression.number),
    [4, 2], "its level 5 version: the Cold gains 2d6");
});

test("an activation-less hazard is set by the GM as a lasting area: its template, its reach, its tiers, and only with a sentence naming it", () => {
  const save = (id, name, ability, dc, number, type) => passive("save", {_id: id, name, save: {ability: [ability], dc: {calculation: "", formula: dc}},
    damage: {onSave: "half", parts: [{number, denomination: 10, types: [type]}]}});
  const square = passive("utility", {_id: "actsquare", name: "10-Foot Square", target: {template: {type: "square", size: "10"}, affects: {}}});
  const mold = convertItem(doc("feat", "Test Mold", "test-mold", {description: {value: "<p>One patch covers a 10-foot square. When a creature "
    + "enters a space within 5 feet of the mold for the first time on a turn or starts its turn there, the creature makes a DC 12 Constitution "
    + "saving throw, taking 22 (4d10) Cold damage on a failed save.</p>"}, activities: {a: save("actsave", "", "con", "12", 4, "cold"), b: square}}));
  const [patch] = actions(mold);
  valid(patch);
  const {area, costs, range} = patch.system.definition;
  assert.deepEqual([costs, range, area.shape, area.size.value, area.persistence.duration, area.persistence.triggers[0].on],
    [{allOf: []}, {type: "special"}, "cube", 20, null, ["area.entered", "turn.started"]], "its 10-foot square and 5 feet around it");
  assert.equal(area.persistence.hidden, undefined, "a hazard is in plain sight");
  assert.equal(area.persistence.triggers[0].action.damage[0].damageType, "cold");
  assert.deepEqual(mold.notes, ["hazard: what else its description says is by hand"], "its placing utility is the area, not a passive note");
  assert.equal(noteReason(mold.notes[0]), "hazard: what else its text says (by hand)");
  // A Hazard Actor's copy is an item named "Description/Effects": its Action and area take the Actor's name.
  const held = actions(convertItem(doc("feat", "Description/Effects", "description-effects", {description: {value: "<p>When a creature enters "
    + "a space within 5 feet of the mold for the first time on a turn, the creature makes a DC 12 Constitution saving throw, taking 22 (4d10) "
    + "Cold damage on a failed save.</p>"}, activities: {a: save("actsave", "", "con", "12", 4, "cold"), b: square}}),
  {creature: {name: "Test Mold", itemNames: {}}}))[0];
  assert.deepEqual([held.name, held.system.definition.label, held.system.definition.area.persistence.triggers[0].action.label],
    ["Test Mold (save)", "Test Mold", "Test Mold"]);
  // A radius widens once by its reach, not on both sides.
  const ring = actions(convertItem(doc("feat", "Test Ring", "test-ring", {description: {value: "<p>When a creature enters a space within 5 feet "
    + "of the ring for the first time on a turn, it makes a DC 12 Constitution saving throw, taking 22 (4d10) Cold damage.</p>"}, activities: {
    a: save("actsave", "", "con", "12", 4, "cold"), b: passive("utility", {_id: "actcircle", name: "Circle", target: {template: {type: "sphere",
      size: "10"}, affects: {}}})}})))[0].system.definition.area;
  assert.deepEqual([ring.shape, ring.size.value], ["radial", 15]);

  const gas = convertItem(doc("feat", "Test Gas", "test-gas", {description: {value: "<p>Any creature that enters the gas for the first time on "
    + "a turn or starts its turn there makes a DC 12 Constitution saving throw, taking 5 (1d10) Poison damage.</p>"}, activities: {
    a: passive("utility", {_id: "actplace", name: "Place Gas", target: {template: {type: "cube", size: "10"}, affects: {}}}),
    b: save("acttier1", "Level 1-4 Save", "con", "12", 1, "poison"), c: save("acttier2", "Level 5-10 Save", "con", "14", 2, "poison")}}));
  assert.deepEqual(actions(gas).map(tier => [tier.name, tier.system.definition.area.size.value,
    tier.system.definition.area.persistence.triggers[0].action.save.dc.value]), [["Test Gas (Level 1-4 Save)", 10, 12], ["Test Gas (Level 5-10 Save)", 10, 14]]);

  const webs = convertItem(doc("feat", "Test Webs", "test-webs", {description: {value: "<p>These areas are Difficult Terrain. A creature that "
    + "enters the webs for the first time on a turn or starts its turn there must succeed on a DC 12 Dexterity saving throw. Each 10-foot Cube "
    + "of webs has AC 10.</p>"}, activities: {a: passive("save", {_id: "actweb", save: {ability: ["dex"], dc: {formula: "12"}}, damage: {parts: []}})}}));
  const web = actions(webs)[0].system.definition.area;
  assert.deepEqual([web.size.value, web.persistence.difficultTerrain], [10, {types: []}], "the Cube its text names");

  // One whose sentence names neither its save nor its damage (a Vicious Vine's coiling) stays by hand.
  const vine = convertItem(doc("feat", "Test Vine", "test-vine", {description: {value: "<p>When a creature enters a space within 5 feet of the "
    + "vine for the first time on a turn, the vine tries to coil around it. The target must succeed on a DC 12 Dexterity saving throw.</p>"},
  activities: {a: save("actvine", "Save Level 1-4", "dex", "12", 1, "necrotic")}}));
  assert.deepEqual([actions(vine).length, vine.notes], [0, ["\"Save Level 1-4\" is passive or triggered: not automated"]]);
  // Nor is one with any activation (Fireball Fungus).
  const fungus = convertItem(doc("feat", "Test Fungus", "test-fungus", {description: {value: "<p>A creature that enters it for the first time on "
    + "a turn makes a DC 12 Dexterity saving throw, taking Fire damage.</p>"}, activities: {a: activity("save", {activation: {type: "special"},
    save: {ability: ["dex"], dc: {formula: "12"}}, damage: {parts: [{number: 1, denomination: 10, types: ["fire"]}]}})}}));
  assert.equal(actions(fungus)[0]?.system.definition.area?.persistence, undefined);
});

test("a rolling hazard others can only check against is still a hazard: its radius, its Difficult Terrain and its failure's condition", () => {
  const boulder = (text, extra={}) => convertItem(doc("equipment", "Test Boulder", "test-boulder", {description: {value: text}, activities: {
    a: passive("save", {_id: "actboulder", save: {ability: ["dex"], dc: {calculation: "", formula: "14"}},
      damage: {onSave: "none", parts: [{number: 4, denomination: 10, types: ["bludgeoning"]}]}}),
    b: activity("check", {_id: "actbrake", name: "Brake", check: {ability: "str", skill: "ath", dc: {calculation: "", formula: "18"}}}), ...extra}}));
  const TEXT = "<p>A 10-foot-radius boulder rolls down the hall. Creatures can climb over it, treating it as &amp;Reference[Difficult Terrain]. "
    + "When the boulder enters a creature's space for the first time on a turn, that creature must succeed on a DC 14 Dexterity saving throw "
    + "or take 22 (4d10) Bludgeoning damage and have the &amp;Reference[Prone apply=false] condition.</p>";
  const rolled = boulder(TEXT);
  const [trap, brake] = actions(rolled);
  valid(trap);
  const {area, costs, range} = trap.system.definition;
  assert.deepEqual([costs, range, area.shape, area.size.value, area.persistence.difficultTerrain, area.persistence.triggers[0].on],
    [{allOf: []}, {type: "special"}, "radial", 10, {types: []}, ["area.entered"]]);
  assert.deepEqual(area.persistence.triggers[0].action.effects, [{id: "effect-1", type: "condition", conditionId: "prone", saveOutcomePolicy: "failure"}]);
  assert.deepEqual(brake.system.definition.check.dc, {value: 18}, "the check stays its own Action");
  assert.deepEqual(rolled.notes, ["hazard: what else its description says is by hand", "save: a failure gives prone (its text); the rest is by hand"]);
  // Its gear keeps the document's id, which it held while the save was passive; the trap takes its own.
  const gear = rolled.items.find(item => item.type === "gear");
  assert.equal(gear._id, "testboulder00000");
  assert.notEqual(trap._id, gear._id);
  assertReads(text => actions(boulder(text))[0]?.system.definition.area?.persistence.triggers[0].action.effects, {
    reads: [{name: "a condition after its damage", text: TEXT, expected: [{id: "effect-1", type: "condition", conditionId: "prone",
      saveOutcomePolicy: "failure"}]},
    // A time its sentence gives stays on it (failedSaveOutcome), so the condition does not outlast it.
    {name: "a timed condition", text: TEXT.replace("Prone apply=false] condition", "Poisoned apply=false] condition for 1 minute"),
      expected: [{id: "effect-1", type: "condition", conditionId: "poisoned", saveOutcomePolicy: "failure", duration: {value: 1, units: "minutes"}}]}],
    // The damage alone gives no condition; a sentence naming no condition gives none.
    misses: [{name: "damage only", text: TEXT.replace(" and have the &amp;Reference[Prone apply=false] condition", "")}]});
  // "can" before "treating it as" is the creatures' move, not a caster's choice; a caster's "can turn ... into" stays none.
  assertReads(text => actions(boulder(text))[0]?.system.definition.area?.persistence.difficultTerrain, {
    reads: [{name: "treating it as", text: TEXT, expected: {types: []}}],
    misses: [{name: "a caster's choice", text: TEXT.replace("Creatures can climb over it, treating it as", "You can turn the hall into")}]});
  // An Action used on its own (not a check against it) still keeps it from being a hazard.
  assert.equal(actions(boulder(TEXT, {c: activity("utility", {_id: "actpush", name: "Push"})}))
    .some(item => item.system.definition.area?.persistence), false);
});

test("a hazard touched or waded into is set like one entered, takes no damage on a success unless halved, and forbids spells as its words say", () => {
  // Synthetic wording in the shape of the DMG hazards' (a thorn hedge, a cursed pool), dnd5e's onSave "half" as its data has.
  const hazard = (text, effects=[], extra={}) => convertItem(doc("feat", "Test Hazard", "test-hazard", {description: {value: text}, activities: {
    a: passive("save", {_id: "actthorns", save: {ability: ["int"], dc: {calculation: "", formula: "14"}},
      damage: {onSave: "half", parts: [{number: 2, denomination: 8, types: ["psychic"]}]}, effects: effects.map(effect => ({_id: effect._id, onSave: false}))}),
    ...extra}}, effects));
  const area = text => actions(hazard(text))[0]?.system.definition.area?.persistence?.triggers[0].on;
  const HEDGE = "<p>Whenever a creature comes into contact with the hedge for the first time on a turn, it must succeed on a DC 14 Intelligence "
    + "saving throw or take 9 (2d8) Psychic damage.</p>";
  const POOL = "<p>A creature that enters the pool or starts its turn in the pool makes a DC 14 Intelligence saving throw, taking 9 (2d8) Psychic "
    + "damage on a failure.</p>";
  assertReads(area, {
    reads: [{name: "contact on a turn", text: HEDGE, expected: ["area.entered"]},
      {name: "in contact, not into it", text: HEDGE.replace("comes into contact", "comes in contact"), expected: ["area.entered"]},
      {name: "entering or starting a turn in it", text: POOL, expected: ["area.entered", "turn.started"]},
      {name: "the first-time wording still", text: POOL.replace("enters the pool or starts its turn in the pool", "enters the pool for the first time on a turn"),
        expected: ["area.entered"]}],
    // Contact without a turn's first time, and entering without a turn starting there, say neither.
    misses: [{name: "contact at any time", text: HEDGE.replace(" for the first time on a turn", "")},
      {name: "entering alone", text: POOL.replace(" or starts its turn in the pool", "")}]});
  const hedge = hazard(HEDGE, [], {b: passive("utility", {_id: "actplace", name: "Place Hedge", target: {template: {type: "line", size: "10", width: "5"}, affects: {}}})});
  const [set] = actions(hedge);
  valid(set);
  assert.deepEqual([set.system.definition.area.shape, set.system.definition.area.size.value, set.system.definition.area.width?.value],
    ["line", 10, 5], "its placing line is its area");
  const success = text => actions(hazard(text))[0]?.system.definition.area.persistence.triggers[0].action.damage[0].saveOutcomePolicy.success;
  assertReads(success, {
    // "must succeed ... or take" is no damage on a success, whatever dnd5e's onSave.
    reads: [{name: "or take", text: HEDGE, expected: "none"}, {name: "on a failure only", text: POOL, expected: "none"},
      {name: "halved", text: POOL.replace("on a failure", "on a failure or half as much damage on a success"), expected: "half"},
      {name: "half the damage", text: POOL.replace("on a failure", "on a failure or half the damage on a success"), expected: "half"},
      {name: "Success: Half damage", text: POOL.replace("</p>", " Success: Half damage.</p>"), expected: "half"}],
    misses: [{name: "not a hazard", text: HEDGE.replace(" for the first time on a turn", "")}]});
  // Its failure's "can't cast spells or take the Magic action": Befuddled's Forbid on the effect it gives.
  const blank = {_id: "effpool000000000", name: "Test Pool Curse", type: "base", transfer: false, statuses: [], changes: [],
    duration: {seconds: 864000}, description: ""};
  const curse = text => actions(hazard(text, [blank]))[0]?.system.definition.area.persistence.triggers[0].action.effects?.[0]?.ruleElements;
  const CURSED = POOL.replace("on a failure.", "on a failed save. On a failed save, the creature also can't cast spells or take the Magic action for 10 days.");
  assertReads(curse, {
    reads: [{name: "no spells or Magic action", text: CURSED, expected: [{schemaVersion: 1, id: "no-spells-or-magic", type: "Forbid",
      data: {actions: {tagsAny: ["spell", "magical"]}}}]}],
    misses: [{name: "only spells", text: CURSED.replace(" or take the Magic action", "")},
      {name: "a ward saying it can", text: CURSED.replace("also can't cast spells", "can still cast spells")}],
    none: []});
  // "An affected creature can ... without suffering any additional effects": its effect marks it, and the trigger leaves a
  // marked creature out, so one already cursed is not saved, damaged or cursed again as each turn starts in it.
  const SPARED = CURSED.replace("</p>", " An affected creature can wade in the pool without suffering any additional effects.</p>");
  const sprung = text => actions(hazard(text, [blank]))[0]?.system.definition.area.persistence.triggers[0].action;
  assertReads(text => sprung(text)?.targeting?.eligible, {
    reads: [{name: "an affected creature spared", text: SPARED, expected: {missingCondition: "test-hazard-affected"}}],
    misses: [{name: "no such words", text: CURSED}, {name: "an unaffected one", text: SPARED.replace("An affected creature", "A creature")}]});
  assert.deepEqual([sprung(SPARED).effects[0].statuses, sprung(CURSED).effects[0].statuses], [["test-hazard-affected"], undefined],
    "its effect carries the mark only when spared");
  valid(actions(hazard(SPARED, [blank]))[0]);
});

test("any damaging save whose sentence gives a condition with its damage gets it, not another activity's", () => {
  const SENTENCE = "<p>A creature that drinks it must succeed on a DC 13 Constitution saving throw or take 2 (1d4) Poison damage and have the Poisoned condition.</p>";
  const tonic = (text, extra={}) => convertItem(doc("consumable", "Test Tonic", "test-tonic", {description: {value: text}, activities: {
    a: activity("save", {_id: "acttonic", save: {ability: ["con"], dc: {calculation: "", formula: "13"}},
      damage: {onSave: "none", parts: [{number: 1, denomination: 4, types: ["poison"]}]}}), ...extra}}));
  assertReads(text => actions(tonic(text)).find(item => item.system.definition.save?.ability === "fortitude")?.system.definition.effects, {
    reads: [{name: "a condition after its damage", text: SENTENCE,
      expected: [{id: "effect-1", type: "condition", conditionId: "poisoned", saveOutcomePolicy: "failure"}]}],
    misses: [{name: "damage only", text: SENTENCE.replace(" and have the Poisoned condition", "")},
      // The sentence names another save's ability and damage: its condition is that save's.
      {name: "another activity's sentence", text: SENTENCE.replace("Constitution", "Wisdom").replace("Poison damage", "Psychic damage")}]});
});


test("a golem made over days is still summoned, spending the manual's one use (its long activation is informational)", () => {
  const golem = name => activity("summon", {_id: `act${name.toLowerCase()}`, name: `Create ${name} Golem`, activation: {type: "special"},
    profiles: [{count: "", uuid: `Compendium.dnd5e.actors24.Actor.${name.toLowerCase()}`}]});
  const manual = convertItem(doc("equipment", "Manual of Golems", "manual-of-golems", {type: {value: "wondrous"}, description: {value: "<p>Once "
    + "you finish creating the golem, the book is consumed in eldritch flames.</p>"}, activities: {a: golem("Clay"), b: golem("Iron")}}),
  {creatures: {clay: "Compendium.wildpath.srd-creatures.Actor.clay", iron: "Compendium.wildpath.srd-creatures.Actor.iron"}});
  assert.equal(actions(manual)[0].system.definition.summon.actorRef, "Compendium.wildpath.srd-creatures.Actor.clay");
  // One golem in all: each of its summons spends the same single use, which nothing refills.
  for ( const made of actions(manual) ) {
    assert.deepEqual(made.system.definition.costs, {allOf: [{capability: "manual-of-golems", amount: 1}]});
    assert.deepEqual(made.system.ruleElements.find(rule => rule.type === "GrantResource").data,
      {resourceId: "manual-of-golems", label: "Manual of Golems", maximum: {type: "constant", value: 1}, recovery: "none"});
  }
  assert.deepEqual(realGapNotes(manual.notes), []);
});

test("Summon Dragon: its caster chooses a Shared Resistance; the spirit's own activities are that choice; Dragon Companion casts it free", () => {
  const spell = convertItem(doc("spell", "Summon Dragon", "summon-dragon", {level: 5, preparation: {mode: "prepared"}, properties: ["concentration"],
    duration: {value: "1", units: "hour"}, range: {value: "60", units: "ft"}, activities: {a: activity("summon", {profiles: [{count: "",
      uuid: "Compendium.dnd5e.actors24.Actor.spirit"}]})}}), {creatures: {spirit: "Compendium.wildpath.srd-creatures.Actor.spirit"}});
  const definition = actions(spell)[0].system.definition;
  const choice = definition.configuration.find(entry => entry.id === "summoner-gains");
  assert.deepEqual(choice.options.map(option => option.id), ["acid", "cold", "fire", "lightning", "poison"]);
  assert.deepEqual(choice.effects, [{type: "keepEffect", effectIds: ["acid", "cold", "fire", "lightning", "poison"]}]);
  assert.deepEqual(definition.effects.map(effect => [effect.appliesTo, effect.concentration, effect.ruleElements[0].data.damageTypes]),
    ["acid", "cold", "fire", "lightning", "poison"].map(type => ["source", true, [type]]));
  valid({name: "Summon Dragon", system: {definition: {...definition, label: "Summon Dragon"}}});

  const shared = convertItem(doc("feat", "Shared Resistances", "shared-resistances", {description: {value: "<p>You have Resistance.</p>"},
    activities: {a: passive("utility", {name: "Share Acid Resistance"})}}));
  assert.deepEqual(shared.notes, []);

  const companion = convertItem(doc("feat", "Dragon Companion", "dragon-companion", {uses: {max: "1", recovery: [{period: "lr", type: "recoverAll"}]},
    description: {value: "<p>You can cast @UUID[Compendium.dnd5e.spells24.Item.phbsplSummonDrag]{Summon Dragon} once without a spell slot.</p>"
      + "<p>Whenever you start casting the spell, you can modify it so that it doesn't require Concentration. If you do so, the spell's"
      + " duration becomes 1 minute for that casting.</p>"},
    activities: {a: passive("utility", {name: "Expend Use"})}}));
  const [feature] = companion.items;
  assert.deepEqual(feature.flags.wildpath.freeCast, {spells: ["summon-dragon"], resourceId: "free-cast.dragon-companion"});
  assert.deepEqual(feature.system.ruleElements.map(rule => rule.data.resourceId), ["free-cast.dragon-companion"], "its dnd5e uses are this pool");
  // Its cast without Concentration is its cast option (gap framework 4); only its cast without a Material component is by hand.
  assert.deepEqual(feature.flags.wildpath.castOption.effects, [{type: "set-duration", duration: {value: 1, units: "minutes"}, concentration: false}]);
  assert.deepEqual(companion.notes, ["free cast: Summon Dragon without a Material component is by hand"]);
  assert.equal(noteReason(companion.notes[0]), "free cast: an option of its cast (by hand)");
});

test("Robe of Scintillating Colors: its light and Disadvantage on its wearer, the others' Stun save, its save activity folded in", () => {
  const robe = convertItem(doc("equipment", "Robe of Scintillating Colors", "robe-of-scintillating-colors", {type: {value: "wondrous"},
    uses: {max: "3", recovery: []}, activities: {
      a: passive("save", {save: {ability: "wis", dc: {formula: "15"}}, effects: [{_id: "stun", onSave: false}]}),
      b: activity("utility", {_id: "acthues", name: "Display Dazzling Hues", consumption: {targets: [{type: "itemUses", value: "1"}]},
        target: {template: {type: "radius", size: "30"}, affects: {type: "self"}}})}}, [{_id: "stun", name: "Stunned", statuses: ["stunned"]}]));
  const hues = actions(robe).find(item => item.name.endsWith("(Display Dazzling Hues)"));
  const {save, area, effects, targeting} = hues.system.definition;
  assert.deepEqual([save, area.shape, area.size.value], [{ability: "wits", dc: {value: 15}}, "emanation", 30]);
  // "each creature in the Bright Light that can see you" (Q75): only one that sees its wearer, lit by the robe, saves.
  assert.deepEqual(targeting.eligible, {equals: {path: "seesLitSource", value: true}});
  assert.deepEqual(effects.map(effect => [effect.conditionId ?? effect.appliesTo, effect.duration]),
    [["stunned", {value: 1, units: "rounds", expiry: "sourceTurnEnd"}], ["source", {value: 1, units: "rounds", expiry: "sourceTurnEnd"}]]);
  assert.deepEqual(effects[1].ruleElements.map(rule => rule.type), ["GrantLight", "RollMode"]);
  valid(hues);
  assert.deepEqual(robe.notes, []);
});

test("a save whose failure only tells or sends its creature off the Scene is narrative: by document (Heart Sight) or activity (Violet)", () => {
  const save = {save: {ability: "cha", dc: {formula: "12"}}, damage: {parts: []}};
  const sight = convertItem(doc("feat", "Heart Sight", "heart-sight", {activities: {a: activity("save", save)}}));
  assert.deepEqual(sight.notes, ["rolled (save, narrative): who failed is all there is; its description says the rest"]);
  assert.equal(noteReason(sight.notes[0]), "narrative save (it tells or hides; nothing to automate)");
  assert.deepEqual(realGapNotes(sight.notes), []);
  const spray = convertItem(doc("spell", "Test Spray", "test-spray", {level: 7, preparation: {mode: "prepared"},
    activities: {a: activity("save", {...save, name: "Violet Save (Wis)"}), b: activity("save", {...save, _id: "actother", name: "Other Save"})}}));
  assert.deepEqual(realGapNotes(spray.notes), ["rolled (save); what it does is by hand"], "only the violet ray is narrative");
  // A concentration save's marker on those that fail (Dispel Evil and Good's Dismissal).
  const dismissal = convertItem(doc("spell", "Dispel Evil and Good", "dispel-evil-and-good", {level: 5, preparation: {mode: "prepared"},
    properties: ["concentration"], activities: {a: activity("save", {...save, name: "Dismissal"})}}));
  assert.ok(dismissal.notes.includes("save: a failure marks its creature (narrative)"));
});

test("a failed save's conditions from its text: 'or the target has', its size limit, escape DC, duration, a second condition, Exhaustion", () => {
  const save = (ability, dc) => activity("save", {save: {ability, dc: {formula: dc}}, damage: {parts: []}});
  const hand = convertItem(doc("feat", "Grasping Hand", "grasping-hand", {description: {value: "<p>The hand attempts to grapple a Huge or smaller "
    + "creature within 5 feet of it. The target must succeed on a Dexterity saving throw, or the target has the &amp;Reference[Grappled] condition, "
    + "with an escape DC equal to your spell save DC.</p>"}, activities: {a: save("dex", "15")}}));
  assert.deepEqual(actions(hand)[0].system.definition.effects, [{id: "effect-1", type: "condition", conditionId: "grappled",
    saveOutcomePolicy: "failure", maxSize: "huge", metadata: {escapeDC: 15,
      endsWhen: [{when: "incapacitated", of: "source"}, {when: "sourceFar", feet: 5}]}}]);
  assert.deepEqual(hand.notes, []);
  const net = convertItem(doc("weapon", "Net", "net", {description: {value: "<p>The target must succeed on a Dexterity saving throw or have the "
    + "&amp;Reference[Restrained] condition until it escapes. The target succeeds automatically if it is Huge or larger. To escape, the target "
    + "must take an action to make a [[/skill ath 10]] check, freeing the Restrained creature on a success.</p>"}, activities: {a: save("dex", "12")}}));
  assert.deepEqual(actions(net)[0].system.definition.effects[0], {id: "effect-1", type: "condition", conditionId: "restrained",
    saveOutcomePolicy: "failure", maxSize: "large", metadata: {escapeDC: 10, escapeSkills: ["athletics"]}}, "its check is Athletics only");
  // Its body, when its text gives one, is its hold's holder (dnd5e-converter-escapes): nothing of its failure is by hand.
  assert.deepEqual(net.notes, []);
  const mucus = convertItem(doc("consumable", "Crawler Mucus", "crawler-mucus", {type: {value: "poison"}, description: {value: "<p>A creature must "
    + "succeed on a DC 13 Constitution saving throw or have the &amp;Reference[Poisoned apply=false] condition for 1 minute. The creature also has "
    + "the &amp;Reference[Paralyzed apply=false] condition while Poisoned in this way. The creature repeats the save at the end of each of its "
    + "turns, ending the effect on itself on a success.</p>"}, activities: {a: save("con", "13")}}));
  const lasting = {saveOutcomePolicy: "failure", duration: {value: 1, units: "minutes"}, repeatSave: "turnEnd"};
  assert.deepEqual(actions(mucus)[0].system.definition.effects, [{id: "effect-1", type: "condition", conditionId: "poisoned", ...lasting},
    {id: "effect-2", type: "condition", conditionId: "paralyzed", ...lasting}]);
  assert.deepEqual(mucus.notes, []);
  const ring = convertItem(doc("equipment", "Ring of X-ray Vision", "ring-of-x-ray-vision", {description: {value: "<p>Whenever you use the ring "
    + "again before taking a Long Rest, you must succeed on a DC 15 Constitution saving throw or gain 1 &amp;Reference[Exhaustion] level.</p>"},
  activities: {a: save("con", "15")}}));
  const tired = actions(ring).find(item => item.system.definition.save);
  assert.deepEqual(tired.system.definition.effects, [{id: "effect-1", type: "condition", conditionId: "exhaustion", saveOutcomePolicy: "failure",
    levels: 1}]);
  valid(tired);
});

test("a summon's forms: those outside the SRD left out, one stat block for split forms, a higher slot's creatures from that slot", () => {
  const summon = (profiles, data={}) => activity("summon", {profiles, summon: {mode: ""}, ...data});
  const uuid = id => `Compendium.dnd5e.actors24.Actor.${id}`;
  const creatures = {mmImp: "Compendium.wildpath.srd-creatures.Actor.mmImp", mmSprite: "Compendium.wildpath.srd-creatures.Actor.mmSprite",
    phbmobGiantInsec: "Compendium.wildpath.srd-creatures.Actor.phbmobGiantInsec",
    mmGhoul: "Compendium.wildpath.srd-creatures.Actor.mmGhoul", mmGhast: "Compendium.wildpath.srd-creatures.Actor.mmGhast"};
  const chain = convertItem(doc("feat", "Pact of the Chain", "pact-of-the-chain", {activities: {a: summon([{uuid: uuid("mmImp")},
    {uuid: uuid("mmSprite")}, {uuid: uuid("mmSlaadTadpole00")}])}}), {creatures, names: {mmSlaadTadpole00: "Slaad Tadpole"}});
  assert.deepEqual(actions(chain)[0].system.definition.configuration.at(-1).options.map(option => option.id), [creatures.mmImp, creatures.mmSprite]);
  assert.deepEqual(chain.notes, ["summon: not in the SRD, so not offered: Slaad Tadpole"]);
  assert.deepEqual(realGapNotes(chain.notes), []);
  // A form no data names at all is still a gap.
  assert.ok(convertItem(doc("feat", "Pact of the Chain", "pact-of-the-chain", {activities: {a: summon([{uuid: uuid("mmImp")},
    {uuid: "Compendium.dnd5e.monsters.Actor.unknown"}])}}), {creatures}).notes.includes("summon: its creature is not among the converted creatures"));
  const insect = convertItem(doc("spell", "Giant Insect", "giant-insect", {level: 4, preparation: {mode: "prepared"}, description: {value:
    "<p>It uses the <strong>@UUID[Compendium.dnd5e.actors24.Actor.phbmobGiantInsec]{Giant Insect}</strong> stat block.</p>"},
  activities: {a: summon([{uuid: uuid("phbginGiantCenti")}, {uuid: uuid("phbginGiantSpide")}])}}), {creatures});
  assert.equal(actions(insect)[0].system.definition.summon.actorRef, creatures.phbmobGiantInsec);
  const undead = convertItem(doc("spell", "Create Undead", "create-undead", {level: 6, preparation: {mode: "prepared"},
    activities: {a: summon([{count: "@item.level - 3", uuid: uuid("mmGhoul")}, {count: "@item.level - 6", level: {min: 8}, uuid: uuid("mmGhast")}])}}),
  {creatures});
  const castLevel = {type: "context", path: "castLevel"};
  assert.deepEqual(actions(undead)[0].system.definition.summon.counts, [
    {actorRef: creatures.mmGhoul, count: {type: "subtract", terms: [castLevel, {type: "constant", value: 3}]}},
    {actorRef: creatures.mmGhast, count: {type: "table", key: castLevel, rows: {8: {type: "subtract", terms: [castLevel, {type: "constant", value: 6}]}},
      default: {type: "constant", value: 0}}}]);
  assert.deepEqual(realGapNotes(undead.notes), []);
});

test("a utility that only teleports: 'you teleport up to 30 feet', 'teleports itself or a willing demon ... up to 60 feet'; not one that attacks", () => {
  const teleport = (identifier, text, range) => convertItem(doc("feat", identifier, identifier, {description: {value: `<p>${text}</p>`},
    activities: {a: activity("utility", {activation: {type: "bonus"}, range: {value: range, units: "ft"}})}}));
  assert.deepEqual(actions(teleport("clouds-jaunt", "As a Bonus Action, you magically teleport up to 30 feet to an unoccupied space you can see.", "30"))[0]
    .system.definition.teleport, {distance: 30});
  assert.deepEqual(actions(teleport("teleport", "The balor teleports itself or a willing demon within 10 feet of itself up to 60 feet to an "
    + "unoccupied space the balor can see.", "60"))[0].system.definition.teleport, {distance: 60});
  const prowl = teleport("arcane-prowl", "The sphinx can teleport up to 30 feet to an unoccupied space it can see, and it makes one Claw attack.", "30");
  assert.equal(actions(prowl)[0].system.definition.teleport, undefined);
});

test("Break Enchantment ends Charmed and Frightened; Feather Fall takes a fall's damage off, cast from a ring with its Reaction", () => {
  const dispel = convertItem(doc("spell", "Dispel Evil and Good", "dispel-evil-and-good", {level: 5, preparation: {mode: "prepared"},
    activities: {a: activity("utility", {name: "Break Enchantment", range: {override: true, units: "touch"},
      target: {override: true, template: {}, affects: {count: "1", type: "creature"}}, consumption: {spellSlot: false, targets: []}})}}));
  assert.deepEqual(actions(dispel)[0].system.definition.effects, [{id: "effect-1", type: "condition", conditionId: "charmed", levels: -1},
    {id: "effect-2", type: "condition", conditionId: "frightened", levels: -1}]);
  const feather = doc("spell", "Feather Fall", "feather-fall", {level: 1, preparation: {mode: "prepared"}, activation: {type: "reaction"},
    range: {value: "60", units: "ft"}, activities: {a: activity("utility", {activation: {type: "action", override: false}})}});
  feather._id = "phbsplFeatherFal";
  const spell = actions(convertItem(feather))[0];
  const trigger = spell.system.ruleElements.find(rule => rule.type === "Trigger").data;
  assert.deepEqual([trigger.event, trigger.match], ["damage.applied", {phase: "before", tagsAll: ["fall"]}]);
  assert.deepEqual(spell.system.definition.rider, {reduceDamage: {dice: {type: "constant", value: 120}}, protects: "target",
    otherFalls: {count: 4, range: 60}});
  const ring = convertItem(doc("equipment", "Air Ring", "air-ring", {type: {value: "ring"}, activities: {
    a: activity("cast", {spell: {uuid: "Compendium.dnd5e.spells24.Item.phbsplFeatherFal", level: "1"}})}}), {spells: {phbsplFeatherFal: feather}});
  const cast = actions(ring).find(item => item.name === "Air Ring: Feather Fall");
  assert.deepEqual(cast.system.definition.costs, {allOf: [{capability: "reaction", amount: 1}]});
  assert.ok(cast.system.ruleElements.some(rule => rule.type === "Trigger"));
});

test("a summoned creature's move its summoner pays for (an Arcane Eye's Move); a creature's own Darkness Aura; an infernal wound", () => {
  const creature = (name, item) => ({_id: name.replace(/\W/g, "").padEnd(16, "0").slice(0, 16), name, type: "npc", items: [item],
    system: {source: SRD, details: {cr: 1}, abilities: {}, attributes: {hp: {max: 10}, movement: {walk: "30"}, ac: {calc: "natural", flat: 12}},
      traits: {size: "med"}}});
  const move = doc("feat", "Move", "move", {description: {value: "<p>As a Bonus Action, you can move the eye up to 30 feet in any direction.</p>"},
    activities: {a: activity("utility", {activation: {type: "bonus", condition: "Bonus Action used by summoner"}})}});
  const eyeActor = convertActor(creature("Arcane Eye", move)).actor;
  const eye = eyeActor.items.find(item => item.name === "Move").system.definition;
  assert.deepEqual([eye.costs, eye.controllerCosts], [{allOf: []}, {allOf: [{capability: "bonus-action", amount: 1}]}]);
  assert.deepEqual(eye.effects[0].ruleElements.map(rule => rule.data), [{domains: ["resources.movement.max"], modifierType: "untyped",
    value: 30}], "30 feet of movement, and no ram");
  assert.equal(eyeActor.system.resources.movement.base, 0, "no Speed of its own: it moves only when its summoner moves it (Q99 (c))");
  const aura = doc("feat", "Darkness Aura", "darkness-aura", {activities: {a: activity("utility", {range: {units: "self"},
    target: {template: {type: "radius", size: "15", units: "ft"}, affects: {}}, duration: {units: "minute", value: "10", concentration: true}})}});
  const dark = convertActor(creature("Darkmantle", aura)).actor.items.find(item => item.name === "Darkness Aura").system.definition;
  assert.deepEqual(dark.area.persistence, {duration: {unit: "round", value: 100}, concentration: true,
    light: {bright: 15, darkness: true, spellLevel: 0}});
  const glaive = doc("feat", "Infernal Glaive", "infernal-glaive", {description: {value: "<p>Failure: The target receives an infernal wound. "
    + "While wounded, the target loses 5 (1d10) Hit Points at the start of each of its turns.</p>"}, activities: {
    a: activity("save", {save: {ability: "con", dc: {formula: "12"}}, damage: {parts: []}, duration: {units: "minute", value: "1"}}),
    b: passive("damage", {_id: "actwound", name: "Damage: Infernal Wound", damage: {parts: [{number: 1, denomination: 10, types: []}]}})}});
  const {actor, notes} = convertActor(creature("Bearded Devil", glaive));
  const wound = actor.items.filter(item => item.type === "action");
  assert.equal(wound.length, 1, "its later damage is no Action");
  const marker = wound[0].system.definition.effects[0];
  assert.deepEqual([marker.duration, marker.ruleElements[0].data.event, marker.ruleElements[0].data.predicate,
    marker.ruleElements[0].data.action.damage[0].damageType], [{value: 1, units: "minutes"}, "turn.started", undefined, "untyped"]);
  // Healing or a Medicine check ending the wound early is by hand.
  assert.deepEqual(realGapNotes(notes), ["Infernal Glaive: save: what ends its wound early (its text) is by hand"]);
});

test("a spell's damage at the start of each turn grows with a higher slot, as a table its slot choice binds (Ensnaring Strike)", () => {
  const strike = convertItem(doc("spell", "Ensnaring Strike", "ensnaring-strike", {level: 1, preparation: {mode: "prepared"},
    description: {value: "<p>The target has the &amp;Reference[Restrained] condition until the spell ends. While Restrained, the target takes "
      + "1d6 Piercing damage at the start of each of its turns.</p>"}, activities: {
      a: activity("save", {save: {ability: "str", dc: {calculation: "spellcasting"}}, damage: {parts: []}, effects: [{_id: "held"}]}),
      b: passive("damage", {_id: "actturn", name: "Start of Turn Damage", damage: {parts: [{number: 1, denomination: 6, types: ["piercing"],
        scaling: {mode: "whole", number: 1}}]}})}}, [{_id: "held", name: "Restrained", statuses: ["restrained"]}]));
  const turn = actions(strike)[0].system.definition.effects.find(effect => effect.ruleElements?.[0]?.type === "Trigger");
  const {key, rows} = turn.ruleElements[0].data.action.damage[0].expression;
  assert.deepEqual([key, rows[1], rows[2]], [{type: "constant", value: "{{spell-slot}}"}, {type: "dice", number: 1, faces: 6},
    {type: "dice", number: 2, faces: 6}]);
  assert.deepEqual(actions(strike)[0].system.definition.configuration.find(choice => choice.id === "spell-slot").effects.at(-1),
    {type: "bindChoice"});
  assert.deepEqual(realGapNotes(strike.notes), []);
});

test("a starting count dnd5e rolls with a one-use passive activity is its pool's rolled start (a Necklace of Fireballs' beads)", () => {
  const necklace = (spent, determine={}) => convertItem(doc("equipment", "Test Necklace", "test-necklace", {uses: {max: "9", spent, recovery: []},
    activities: {
      a: passive("utility", {_id: "actdetermine", name: "Determine Number of Beads", uses: {max: "1", spent: 0, recovery: []},
        consumption: {targets: [{type: "itemUses", value: "-1d6 - 3", target: ""}, {type: "activityUses", value: "1"}]}, ...determine}),
      b: activity("utility", {_id: "actthrow", name: "Throw Bead", consumption: {targets: [{type: "itemUses", value: "1", target: ""}]}})}}));
  const rolled = necklace(9);
  const [throwBead] = actions(rolled);
  assert.deepEqual(actions(rolled).map(item => item.name), ["Test Necklace (Throw Bead)"], "the roll is no use of its own");
  assert.deepEqual(throwBead.system.ruleElements[0].data.current,
    {type: "add", terms: [{type: "dice", number: 1, faces: 6}, {type: "constant", value: 3}]});
  assert.equal(rolled.notes.some(note => note.includes("Determine Number of Beads")), false);
  assert.equal(actions(necklace(0))[0].system.ruleElements[0].data.current, undefined, "uses not starting spent: starts full");
  assert.equal(actions(necklace(9, {activation: {type: "action", override: false}}))[0].system.ruleElements[0].data.current, undefined,
    "an activated give-back is a use, not its start");

  // Uses starting full, never regained, that a utility use doing nothing else spends dice of (a Deck of Illusions' missing
  // cards): its maximum less those dice. Recovered uses, or a use doing more, keep their start.
  const deck = (identifier, {recovery=[], count={}}={}) => convertItem(doc("equipment", "Test Deck", identifier, {uses: {max: "34", spent: 0, recovery},
    activities: {
      a: activity("utility", {_id: "actcount", name: "Count Number of Cards", uses: {max: "1", spent: 0, recovery: []},
        consumption: {targets: [{type: "itemUses", value: "1d20 - 1", target: ""}]}, ...count}),
      b: activity("utility", {_id: "actdraw", name: "Draw Card", consumption: {targets: [{type: "itemUses", value: "1", target: ""}]}})}}));
  const counted = deck("test-deck");
  assert.deepEqual(actions(counted).map(item => item.name), ["Test Deck (Draw Card)"]);
  assert.deepEqual(actions(counted)[0].system.ruleElements[0].data.current, {type: "subtract", terms: [{type: "constant", value: 34},
    {type: "subtract", terms: [{type: "dice", number: 1, faces: 20}, {type: "constant", value: 1}]}]});
  assert.equal(actions(deck("test-deck", {recovery: [{period: "dawn", type: "recoverAll"}]})).length, 2, "regained uses: a use of its own");
  assert.equal(actions(deck("test-deck", {count: {effects: [{_id: "x"}]}})).length, 2, "a use doing more is a use");
  // Where dnd5e's spend misses the text's range, the text's count (Marvelous Pigments' 1d4 pots).
  assert.deepEqual(actions(deck("marvelous-pigments"))[0].system.ruleElements[0].data.current, {type: "dice", number: 1, faces: 4});
});

test("an activity's own paragraph saying \"when you hit\" stays a hit offer beside its activation's condition", () => {
  const band = convertItem(doc("equipment", "Searing Band", "searing-band", {description: {value:
    "Searing Strike. When you hit a creature with a weapon, the target takes an extra 1d6 Fire damage."},
  activities: {a: activity("damage", {name: "Searing Strike", activation: {type: "special", condition: "Hit a creature"},
    damage: {parts: [{number: 1, denomination: 6, types: ["fire"]}]}})}}));
  assert.ok(band.items.some(item => (item.system.ruleElements ?? []).some(rule => (rule.type === "Trigger") && (rule.data.event === "attack.hit"))),
    "its paragraph is the whole text, from its first letter, and still its own");
});

test("an item's summon adds its wielder's ability (a Dancing Sword's Strength) to its attacks' damage", () => {
  const sword = convertItem(doc("weapon", "Dancing Sword", "dancing-sword", {activities: {a: activity("summon", {name: "Activate Sword: Stength",
    profiles: [{uuid: "Compendium.dnd5e.actors24.Actor.dmgDancingSword0"}], summon: {mode: ""}, bonuses: {attackDamage: "@mod"}})}}),
  {creatures: {dmgDancingSword0: "Compendium.wildpath.srd-creatures.Actor.dmgDancingSword0"}});
  assert.deepEqual(actions(sword)[0].system.definition.summon.bonuses, {attackDamage: {type: "ability-modifier", ability: "might"}});
  assert.deepEqual(realGapNotes(sword.notes), []);
});

test("a summon's Hit Points set from its summoner's current ones (Split: half the original's, rounded down)", () => {
  const split = (hp, text="") => convertItem(doc("feat", "Split", "split", {description: {value: text}, activities: {a: activity("summon", {name: "Split",
    profiles: [{uuid: "Compendium.dnd5e.actors24.Actor.mmBlackPudding00", count: "2"}], summon: {mode: ""}, bonuses: {hp}})}}),
  {creatures: {mmBlackPudding00: "Compendium.wildpath.srd-creatures.Actor.mmBlackPudding00"}});
  const own = {type: "context", path: "summon.hp"};
  const current = {type: "resource-current", resource: "health"};
  assertReads(hp => actions(split(hp))[0].system.definition.summon.bonuses?.hp, {reads: [
    {name: "Split", text: "-@summon.attributes.hp.value + floor(@attributes.hp.value / 2)", expected: {type: "subtract",
      terms: [{type: "divide", numerator: current, denominator: {type: "constant", value: 2}, round: "floor"}, own]}},
    {name: "a copy with its summoner's Hit Points", text: "-@summon.attributes.hp.value + @attributes.hp.value",
      expected: {type: "subtract", terms: [current, own]}}],
  misses: [{name: "a lone negative term", text: "-@summon.attributes.hp.value"}, {name: "an unread path", text: "@details.cr"}]});
  const converted = split("-@summon.attributes.hp.value + floor(@attributes.hp.value / 2)");
  valid(actions(converted)[0]);
  assert.deepEqual(realGapNotes(converted.notes), [], "no \"what it gains\" note");
  // Its copies take its place, one size smaller; a trigger its text does not tell stays an honest note.
  const splitting = split("-@summon.attributes.hp.value + floor(@attributes.hp.value / 2)",
    "<p>The ooze splits into two new oozes, each a size smaller, sharing its Hit Points.</p>");
  assert.deepEqual(realGapNotes(splitting.notes), ["summon: when it may split (its trigger's size, Hit Points and damage) is by hand"]);
  assert.deepEqual([actions(splitting)[0].system.definition.summon.replacesSource, actions(splitting)[0].system.definition.summon.initiative], [true, "summoner"]);
  valid(actions(splitting)[0]);
});

test("Fire Opal Flames enchant a weapon and leave the helm's other uses; a Dagger of Venom's coating; an Oathbow's sworn enemy", () => {
  const helm = convertItem(doc("equipment", "Helm of Brilliance", "helm-of-brilliance", {activities: {
    a: activity("enchant", {name: "Fire Opal Flames", effects: [{_id: "flames"}]}),
    b: activity("save", {_id: "actblast", name: "Explosive Emanation", save: {ability: "dex", dc: {formula: "17"}},
      damage: {onSave: "half", parts: [{number: 4, denomination: 6, types: ["fire"]}]}})}}, [{_id: "flames", name: "Burst Into Flames", type: "enchantment"}]));
  const flames = actions(helm).find(item => item.name.includes("Fire Opal")).system.definition;
  assert.deepEqual(flames.effects[0].ruleElements.map(rule => [rule.type, rule.predicate ?? null]),
    [["ExtraDamage", {tagsAny: ["weapon:{{weapon}}"]}], ["GrantLight", null]]);
  // Q18 5: its gems are four pools, rolled once (Q92 (c)), spent by its casts and needed by its powers; its emanation deals one
  // Radiant per gem left, once, and is no hit offer though its text says "When you hit with an attack using the blazing weapon".
  // A second Action of the spell (as Wall of Fire's Ring) spends its gem too; a later use spending no slot (as Prismatic
  // Spray's Indigo save) is carried at its own cost.
  const ball = (name, data={}) => activity("save", {_id: `act${name}`, name, save: {ability: "dex", dc: {calculation: "spellcasting"}},
    damage: {onSave: "half", parts: [{number: 8, denomination: 6, types: ["fire"]}]}, ...data});
  const fireball = doc("spell", "Fireball", "fireball", {level: 3, activities: {a: ball(""), b: ball("Twin"),
    c: ball("Later", {consumption: {spellSlot: false, targets: []}})}});
  fireball._id = "phbsplFireball00";
  const gems = convertItem(doc("equipment", "Helm of Brilliance", "helm-of-brilliance", {attunement: "required", description: {value:
    "<p><strong>Fire Opal Flames.</strong> When you hit with an attack using the blazing weapon, the target takes an extra 1d6 Fire damage.</p>"
    + "<p><strong>Taking Fire Damage.</strong> On a roll of 1, the helm emits beams of light from its remaining gems and is then destroyed.</p>"},
  activities: {
    a: activity("enchant", {name: "Fire Opal Flames", effects: [{_id: "flames"}]}),
    b: activity("cast", {_id: "actcastfire", spell: {uuid: "Compendium.dnd5e.spells24.Item.phbsplFireball00", level: "3",
      challenge: {save: 18, override: true}}}),
    c: activity("save", {_id: "actblast", name: "Explosive Emanation", activation: {type: "special", condition: "Take Fire damage from failing a saving throw"},
      save: {ability: "dex", dc: {formula: "17"}}, target: {override: false, template: {type: "radius", size: "60", units: "ft"}, affects: {type: "creature"}},
      damage: {onSave: "half", parts: [{number: null, denomination: null, bonus: "@scaling", types: ["radiant"]}]}})}},
  [{_id: "flames", name: "Burst Into Flames", type: "enchantment"},
    {_id: "rubyeffect000000", name: "Ruby Resistance", transfer: true, changes: [{key: "system.traits.dr.value", mode: 2, value: "fire"}]}]),
  {spells: {phbsplFireball00: fireball}});
  const [gear] = gems.items;
  const pools = gear.system.ruleElements.filter(rule => rule.type === "GrantResource").map(rule => rule.data);
  assert.deepEqual(pools.map(pool => [pool.resourceId, pool.maximum, pool.current.number, pool.current.faces, pool.recovery]),
    [["helm-of-brilliance-diamond", 10, 1, 10, "none"], ["helm-of-brilliance-ruby", 20, 2, 10, "none"],
      ["helm-of-brilliance-fire-opal", 30, 3, 10, "none"], ["helm-of-brilliance-opal", 40, 4, 10, "none"]]);
  assert.deepEqual(gear.system.ruleElements.find(rule => rule.type === "GrantResistance").predicate,
    {poolLeft: "helm-of-brilliance-ruby"}, "Ruby Resistance while it has a ruby");
  const cast = actions(gems).find(item => item.name === "Helm of Brilliance: Fireball").system.definition;
  assert.deepEqual(cast.costs.allOf.at(-1), {capability: "helm-of-brilliance-fire-opal", amount: 1}, "a fire opal per Fireball");
  assert.deepEqual(actions(gems).find(item => item.name === "Helm of Brilliance: Fireball (Twin)").system.definition.costs.allOf.at(-1),
    {capability: "helm-of-brilliance-fire-opal", amount: 1});
  assert.deepEqual(actions(gems).find(item => item.name === "Helm of Brilliance: Fireball (Later)").system.definition.costs,
    {allOf: [{capability: "action", amount: 1}]});
  assert.deepEqual(actions(gems).find(item => item.name.includes("Fire Opal")).system.definition.requires,
    {poolLeft: "helm-of-brilliance-fire-opal"});
  // Taking Fire Damage: its gear's own Trigger on a d20's 1, no Action of its wearer's.
  assert.equal(actions(gems).some(item => item.name.includes("Explosive Emanation")), false);
  const {data: fire} = gear.system.ruleElements.find(rule => rule.id === "explosive-emanation");
  assert.deepEqual(validateActionDefinition(fire.action).errors, []);
  assert.deepEqual([fire.event, fire.match, fire.around], ["damage.taken", {tagsAll: ["spell", "failed-save"]}, {radius: 60, affects: "others"}]);
  assert.deepEqual([{fire: true}, {cold: true}].map(damageTaken => evaluatePredicate(fire.triggerPredicate, {event: {data: {damageTaken}}}).ok), [true, false]);
  assert.deepEqual(fire.action.damage[0].expression.terms.map(term => [term.type, term.resource]), pools.map(pool => ["resource-current", pool.resourceId]));
  assert.deepEqual(fire.action.damage[0].saveOutcomePolicy, {success: "none", failure: "full"}, "struck by a beam or not");
  const [keep] = fire.action.configuration[0].effects;
  assert.deepEqual([keep.keep["roll-1"], keep.keep["roll-2-20"]], [["struck", "damage-1", "destroyed"], []]);
  assert.deepEqual(realGapNotes(gear.flags.wildpath.conversion.notes), []);
  const dagger = convertItem(doc("weapon", "Dagger of Venom", "dagger-of-venom", {description: {value: "<p>You can take a Bonus Action to "
    + "magically coat the blade with poison.</p>"}, activities: {
    a: activity("enchant", {name: "Coat Blade with Poison", activation: {type: "bonus"}, effects: [{_id: "coat"}]}),
    b: activity("save", {_id: "actpoison", name: "Poison Save", save: {ability: "con", dc: {formula: "15"}},
      damage: {onSave: "none", parts: [{number: 2, denomination: 10, types: ["poison"]}]}})}}, [{_id: "coat", name: "Poison Coat", type: "enchantment"}]));
  assert.deepEqual(actions(dagger).map(item => item.name), ["Dagger of Venom (Coat Blade with Poison)"]);
  const coat = actions(dagger)[0].system.definition;
  assert.deepEqual(coat.costs, {allOf: [{capability: "bonus-action", amount: 1}]});
  const strike = coat.effects[0].ruleElements[0].data;
  assert.deepEqual([coat.effects[0].endsWhen, strike.event, strike.action.save.dc, strike.action.damage[0].damageType],
    ["hits", "attack.hit", {value: 15}, "poison"]);
  const bow = convertItem(doc("weapon", "Oathbow", "oathbow", {activities: {
    a: activity("attack", {name: "Attack Sworn Enemy", damage: {includeBase: true, parts: [{number: 3, denomination: 6, types: ["piercing"]}]}}),
    b: activity("enchant", {name: "Oathbow", effects: [{_id: "oath"}]}),
    c: activity("utility", {_id: "actswear", name: "Swear Oath", activation: {type: "special", condition: "when you make a ranged attack"},
      effects: [{_id: "sworn"}]})}}, [{_id: "oath", name: "Oathbow", type: "enchantment"}, {_id: "sworn", name: "Sworn Enemy", statuses: ["marked"]}]));
  assert.deepEqual(actions(bow).map(item => item.name), ["Oathbow", "Oathbow (Swear Oath)"]);
  const [enchant, swear] = actions(bow).map(item => item.system.definition);
  // Only against its sworn enemy: the mark its wielder gave.
  const rules = enchant.enchant.effects[0].ruleElements;
  assert.deepEqual(rules.map(rule => rule.type), ["RollMode", "ExtraDamage", "RollOutcome"]);
  const asked = {id: "long-range"};
  assert.equal(evaluatePredicate(rules[2].predicate, {tags: ["weapon:{{host}}"], disadvantage: {id: "prone.own-attacks"},
    attack: {fromAttacker: {"sworn-enemy": true}}}).ok, false, "only long range's Disadvantage is lifted");
  for ( const rule of rules ) {
    assert.equal(evaluatePredicate(rule.predicate, {tags: ["weapon:{{host}}"], disadvantage: asked, attack: {fromAttacker: {"sworn-enemy": true}}}).ok, true);
    assert.equal(evaluatePredicate(rule.predicate, {tags: ["weapon:{{host}}"], disadvantage: asked, attack: {fromAttacker: {}}}).ok, false);
  }
  // Sworn once until dawn (its own use), marking its enemy for 7 days; one at a time and other weapons' Disadvantage stay noted.
  assert.deepEqual([swear.costs, swear.targeting.type, swear.effects[0].slug, swear.effects[0].ruleElements, swear.effects[0].duration],
    [{allOf: [{capability: "oathbow-swear-oath", amount: 1}]}, "single", "sworn-enemy", [], {value: 7, units: "days"}]);
  assert.deepEqual(actions(bow)[1].system.ruleElements.find(rule => rule.type === "GrantResource").data,
    {resourceId: "oathbow-swear-oath", label: "Oathbow (Swear Oath)", maximum: {type: "constant", value: 1}, recovery: "longRest"});
  assert.equal(realGapNotes(bow.notes).length, 1);
});

test("a use that sheds Bright and Dim Light is that light on its user: a spell's for its duration and concentration; not an arrow that emits it", () => {
  const blade = convertItem(doc("spell", "Flame Blade", "flame-blade", {level: 2, preparation: {mode: "prepared"}, properties: ["concentration"],
    duration: {value: "10", units: "minute"}, description: {value: "<p>The flaming blade sheds Bright Light in a 10-foot radius and Dim Light for an additional 10 feet.</p>"},
    activities: {a: activity("utility", {name: "Evoke Blade", activation: {type: "bonus"}})}}));
  const [evoke] = actions(blade);
  assert.deepEqual(evoke.system.definition.effects[0].ruleElements, [{schemaVersion: 1, id: "light", type: "GrantLight", data: {bright: 10, dim: 20}}]);
  assert.deepEqual([evoke.system.definition.effects[0].duration, evoke.system.definition.effects[0].concentration], [{value: 10, units: "minutes"}, true]);
  assert.deepEqual(realGapNotes(blade.notes), []);
  valid(evoke);
  const lantern = convertItem(doc("equipment", "Lantern of Revealing", "lantern-of-revealing", {description: {value: "<p>While lit, this hooded lantern "
    + "burns for 6 hours on 1 pint of oil, shedding Bright Light in a 30-foot radius and Dim Light for an additional 30 feet. Invisible creatures "
    + "and objects are visible as long as they are in the lantern's Bright Light.</p>"}, uses: {max: "1", spent: 0, recovery: []},
    activities: {a: activity("utility", {name: "Consume Oil", consumption: {targets: [{type: "itemUses", value: "1", target: "", scaling: {}}]}})}}));
  const [{system}] = actions(lantern);
  assert.deepEqual([system.definition.costs, system.ruleElements], [{allOf: [{capability: "action", amount: 1}]}, []], "it burns Oil, so it is lit again");
  const lit = actions(lantern)[0].system.definition.effects[0];
  assert.deepEqual([lit.duration, lit.ruleElements[1].data], [{value: 6, units: "hours"}, {sense: "seeInvisibility", range: 30}]);
  assertReads(burnsOil, {reads: [{text: "While lit, this hooded lantern burns for 6 hours on 1 pint of oil, shedding light.", expected: true}],
    misses: [{text: "Once lit, the candle burns for 4 hours and is then used up."}, {text: "The oil burns for 2 rounds."}]});
  const bow = convertItem(doc("weapon", "Test Bow", "test-bow", {description: {value: "<p>The arrow emits Bright Light in a 20-foot radius and Dim Light "
    + "for an additional 20 feet.</p>"}, activities: {a: activity("utility", {name: "Arrow"})}}));
  assert.equal(actions(bow)[0].system.definition.effects, undefined);
});

test("a creature's move written as a use: a Dash of its Speed or half, Disengaged without provoking, Hide after; not one ending in an attack", () => {
  const move = text => actions(convertItem(doc("feat", "Bubble Dash", "bubble-dash", {description: {value: `<p>${text}</p>`},
    activities: {a: activity("utility", {activation: {type: "bonus"}})}})))[0].system.definition;
  const dash = move("While underwater, the seahorse moves up to half its Swim Speed without provoking &amp;Reference[Opportunity Attacks].");
  assert.deepEqual(dash.effects.map(effect => effect.slug), ["dashing", "disengaged"]);
  assert.equal(dash.effects[0].ruleElements[0].data.value, 0.5);
  assert.deepEqual(dash.costs, {allOf: [{capability: "bonus-action", amount: 1}]});
  valid({name: "Bubble Dash", system: {definition: {...dash, label: "Bubble Dash"}}});
  const prowl = move("The weretiger moves up to its Speed without provoking OpportunityAttacks. At the end of this movement, the weretiger can take the "
    + "&amp;Reference[Hide apply=false] action.");
  assert.deepEqual([prowl.effects[0].ruleElements[0].data.value, prowl.check?.skill], [1, "stealth"]);
  assert.equal(move("The hyena moves up to half its Speed, and it makes one [[/item .mmBite0000000000]] attack.").effects, undefined,
    "moveThenAttack's");
});

test("Tree Stride teleports as far as both of its distances; Fey Step takes its rider; the Ethereal Plane is the Ethereal condition", () => {
  const tree = convertItem(doc("feat", "Tree Stride", "tree-stride", {description: {value: "<p>The dryad teleports to an unoccupied space within "
    + "[[lookup @range.value activity=x]] feet of a second [[lookup @target.affects.special activity=x]] that is within 60 feet of the previous tree.</p>"},
    activities: {a: activity("utility", {activation: {type: "bonus"}, range: {value: "5", units: "ft"}})}}));
  assert.deepEqual(actions(tree)[0].system.definition.teleport, {distance: 65});
  const step = convertItem(doc("feat", "Fey Step", "fey-step", {description: {value: "<p>The steed teleports, along with its rider, to an unoccupied space "
    + "of your choice up to 60 feet away from itself.</p>"}, activities: {a: activity("utility", {activation: {type: "bonus"}, range: {value: "60", units: "ft"}})}}));
  const stepDefinition = actions(step)[0].system.definition;
  assert.deepEqual([stepDefinition.teleport, stepDefinition.targeting, stepDefinition.range, step.notes], [{distance: 60, withTargets: true},
    {type: "single", required: false, count: 1, notHostile: true, notSelf: true}, {type: "ranged", normal: {value: 5, unit: "ft"}}, []],
    "its rider, the willing creature beside it, goes too; unridden it goes alone");
  const stride = convertItem(doc("feat", "Ethereal Stride", "ethereal-stride", {description: {value: "<p>The nightmare and up to three willing creatures "
    + "within 5 feet of it teleport to the Ethereal Plane from the Material Plane or vice versa.</p>"}, activities: {a: activity("utility", {
      range: {value: "5", units: "ft"}, target: {override: false, template: {}, affects: {type: "willing", count: "3"}}})}}));
  const definition = actions(stride)[0].system.definition;
  assert.deepEqual(definition.effects, [{id: "effect-1", type: "condition", conditionId: "ethereal"},
    {id: "effect-2", type: "condition", conditionId: "ethereal", toggle: true, appliesTo: "source"}], "used again, it comes back");
  assert.deepEqual(definition.targeting, {type: "multiple", required: false, count: 3}, "it may go alone");
  assert.deepEqual(stride.notes, []);
});

test("a teleport taking one willing creature of its choice within 5 feet along takes it (gap F3, read-movement)", () => {
  // Synthetic wordings in the Dire Worg's Warp Step's shape (dnd5e lookups, or the words they stand for).
  const definitionOf = (affects={type: "willing", count: "1", special: "within 5 feet"}) => text => {
    const result = convertItem(doc("feat", "Warp Step", "warp-step", {description: {value: `<p>${text}</p>`}, activities: {a: activity("utility", {
      activation: {type: "bonus"}, range: {value: "30", units: "ft"}, target: {override: false, template: {}, affects}})}}));
    return actions(result)[0]?.system.definition;
  };
  const near = affects => text => {
    const definition = definitionOf(affects)(text);
    return definition?.teleport?.withTargets ? [definition.teleport, definition.targeting, definition.range] : null;
  };
  const taken = [{distance: 30, withTargets: true}, {type: "single", required: false, count: 1, notHostile: true, notSelf: true},
    {type: "ranged", normal: {value: 5, unit: "ft"}}];
  assertReads(near(), {
    reads: [
      {name: "lookups", text: "The hound teleports, along with [[lookup @target.affects.labels.statblock activity=x]] of its choice within "
        + "[[lookup @target.affects.special activity=x]] of it, up to [[lookup @range.value activity=x]] feet to a space it can see.", expected: taken},
      {name: "words", text: "The hound teleports, along with one willing creature of its choice within 5 feet of it, up to 30 feet.", expected: taken}],
    misses: [
      {name: "alone", text: "The hound teleports up to 30 feet to an unoccupied space it can see."},
      {name: "farther", text: "The hound teleports, along with one willing creature of its choice within 10 feet of it, up to 30 feet."}]});
  // More creatures, or farther ones, stay by hand: no teleport read at all, not one leaving the creature behind.
  assert.equal(definitionOf()("The hound teleports, along with one willing creature of its choice within 10 feet of it, up to 30 feet.")
    ?.teleport, undefined, "10 feet in words");
  const lookups = "The hound teleports, along with [[lookup @target.affects.labels.statblock activity=x]] of its choice within "
    + "[[lookup @target.affects.special activity=x]] of it, up to [[lookup @range.value activity=x]] feet.";
  assert.equal(definitionOf({type: "willing", count: "2", special: "within 5 feet"})(lookups)?.teleport, undefined, "two creatures");
  assert.equal(definitionOf({type: "willing", count: "1", special: "within 10 feet"})(lookups)?.teleport, undefined, "10 feet");
});

test("a use giving its user a Speed for a while is that Speed's effect, behind a dim-light requirement (gap F3, read-movement)", () => {
  // Synthetic wordings in the shape of Steps of Night and Psi-Powered Leap (our own words).
  const convert = (text, effects=[]) => convertItem(doc("feat", "Night Flight", "night-flight", {description: {value: `<p>${text}</p>`},
    activities: {a: activity("utility", {activation: {type: "bonus"}, effects})}}));
  const read = text => {
    const definition = actions(convert(text))[0].system.definition;
    return definition.effects ? [definition.requires ?? null, definition.effects[0].duration, definition.effects[0].ruleElements[0].data] : null;
  };
  const speed = {type: "context", path: "actorSystem.resources.movement.max"};
  assertReads(read, {
    reads: [
      {name: "dim light, a minute", text: "As a bonus action when you are in dim light or darkness, you can magically give yourself a flying speed "
        + "equal to your walking speed for 1 minute.", expected: [{not: {equals: {path: "inBrightLight", value: true}}}, {value: 1, units: "minutes"},
        {mode: "fly", distance: speed}]},
      {name: "twice, this turn", text: "You leap with your mind. You gain a flying speed equal to twice your walking speed until the end of the current turn.",
        expected: [null, {value: 0, units: "turns", expiry: "turnEnd"}, {mode: "fly", distance: {type: "multiply", terms: [{type: "constant", value: 2}, speed]}}]},
      {name: "2024 casing", text: "You gain a Swim Speed equal to your Speed for 10 minutes.", expected: [null, {value: 10, units: "minutes"},
        {mode: "swim", distance: speed}]}],
    misses: [
      {name: "no duration", text: "You gain a flying speed equal to your walking speed."},
      {name: "another condition", text: "While you are raging, you gain a climbing speed equal to your walking speed for 1 minute."},
      {name: "a number", text: "You gain a flying speed of 30 feet for 1 minute."},
      {name: "a qualifier after it", text: "You gain a climbing speed equal to your walking speed for 1 hour, but only on ice."},
      {name: "another clause before it", text: "You take 1d10 necrotic damage and gain a flying speed equal to your walking speed for 1 minute."}]});
  assert.deepEqual(convert("You gain a flying speed equal to your walking speed for 1 minute.").notes, []);
  assert.deepEqual(convert("You gain a flying speed equal to your walking speed for 1 minute. You can use this trait a number of times equal to "
    + "your proficiency bonus, and you regain all expended uses when you finish a long rest.").notes, []);
  // Another rule beside the grant is by hand, not dropped.
  assert.deepEqual(convert("You gain a flying speed equal to your walking speed for 1 minute. While you fly, you have resistance to radiant damage.")
    .notes, ["speed: the rest of its text is by hand"]);
  // Another way to pay for it again stays by hand; a use with an effect of its own is that effect's, not this read's.
  assert.deepEqual(convert("You gain a flying speed equal to twice your walking speed until the end of the current turn. You can't do so again until "
    + "you finish a Short Rest, unless you expend a Psionic Energy die to do so.").notes,
  ["cost: taking it again by spending what its text names instead of its use is by hand"]);
  const withEffect = actions(convert("You gain a flying speed equal to your walking speed for 1 minute.", [{_id: "nofx0000000000000"}]))[0];
  assert.notEqual(withEffect.system.definition.effects?.[0]?.ruleElements?.[0]?.type, "GrantMovement");
});

test("a used utility on a trait moving through creatures is that trait; an effect that only hovers takes its text's fly Speed (gap F3, read-movement)", () => {
  const passage = activation => convertItem(doc("feat", "Phase Through", "phase-through", {description: {value: "<p>The spirit can move through "
    + "other creatures and objects as if they were difficult terrain.</p>"}, activities: {a: activity("utility", {activation: {type: activation}})}}));
  for ( const activation of ["action", ""] ) {
    const result = passage(activation);
    assert.deepEqual(actions(result), [], activation || "passive");
    assert.deepEqual(result.items[0].system.ruleElements.map(rule => rule.data.domains[0]), ["occupancy.pass", "occupancy.difficult"]);
    assert.deepEqual(result.notes, [], activation || "passive");
  }
  // One spending a use or lasting a while is a limited form, not always-on passage: it keeps its Action and by-hand note.
  const text = {value: "<p>You become ghostly. You can move through other creatures and objects as if they were difficult terrain.</p>"};
  for ( const [name, system, data] of [["a use", {uses: {max: "1", recovery: [{period: "lr"}]}}, {consumption: {targets: [{type: "itemUses", value: "1"}]}}],
    ["uses alone", {uses: {max: "1", recovery: [{period: "lr"}]}}, {}], ["a minute", {}, {duration: {value: "1", units: "minute"}}]] ) {
    const result = convertItem(doc("feat", "Ghost Form", "ghost-form", {description: text, ...system,
      activities: {a: activity("utility", {activation: {type: "bonus"}, ...data})}}));
    assert.equal(actions(result).length, 1, name);
    assert.match(result.notes[0], /^not automated/u, name);
  }
  // A utility on a trait saying nothing of creatures' spaces is still its own Action.
  assert.equal(actions(convertItem(doc("feat", "Phase Out", "phase-out", {description: {value: "<p>The spirit fades from sight.</p>"},
    activities: {a: activity("utility")}}))).length, 1);

  const ring = text => convertItem(doc("equipment", "Wind Band", "wind-band", {type: {value: "ring"}, description: {value: `<p>${text}</p>`}},
    [{_id: "windbandhover000", name: "Wind Band", transfer: true, disabled: false, changes: [{key: "system.attributes.movement.hover", value: "1", mode: 5}]}]));
  assertReads(text => ring(text).items[0].system.ruleElements.find(rule => rule.type === "GrantMovement")?.data, {
    reads: [
      {name: "2024", text: "While wearing this ring, you have a Fly Speed equal to your Speed and can hover.",
        expected: {mode: "fly", distance: {type: "context", path: "actorSystem.resources.movement.max"}, hover: true}},
      {name: "2014", text: "While wearing this ring, you have a flying speed equal to your walking speed and can hover.",
        expected: {mode: "fly", distance: {type: "context", path: "actorSystem.resources.movement.max"}, hover: true}}],
    misses: [{name: "a number", text: "While wearing this ring, you have a Fly Speed of 30 feet and can hover."}]});
  assert.deepEqual(ring("You can hover.").notes, ["effect: \"Wind Band\" hovers without a fly Speed of its own, not converted"]);
});

test("a form that loses a Speed, a toggled form effect, a swallow with no save, and Elixir of Health's conditions and contagions", () => {
  const self = {override: false, template: {}, affects: {type: "self"}};
  const succubus = convertItem(doc("feat", "Shape-Shift", "shape-shift", {description: {value: "<p>Its game statistics are the same in each form, except "
    + "its Fly Speed is available only in its true form.</p>"}, activities: {a: activity("utility", {activation: {type: "bonus"}, target: self})}}));
  assert.deepEqual(actions(succubus)[0].system.definition.effects[0].ruleElements[0].data,
    {domains: ["speed.fly.multiplier"], modifierType: "untyped", value: 0});
  assert.equal(actions(succubus)[0].system.definition.effects[0].toggle, true, "used again, it flies");
  const form = (id, name) => ({_id: id, name, transfer: false, disabled: false, statuses: [], changes: [{key: "system.attributes.movement.fly", mode: 5, value: "60"}]});
  const shapes = convertItem(doc("feat", "Shape-Shift", "shape-shift", {description: {value: "<p>It shape-shifts to resemble a rat or a raven, or it returns "
    + "to its true form.</p>"}, activities: {a: activity("utility", {activation: {type: "action"}, target: self,
      effects: [{_id: "ratform000000000"}, {_id: "ravenform0000000"}]})}}, [form("ratform000000000", "Rat Form"), form("ravenform0000000", "Raven Form")]));
  const {id, ends, configuration} = actions(shapes)[0].system.definition;
  assert.deepEqual(configuration[0].options.map(option => option.label), ["Rat Form", "Raven Form", "True Form"]);
  assert.deepEqual(configuration[0].effects[0].keep["effect-option-3"], [], "its true form gives it nothing");
  assert.deepEqual(ends, {statuses: [`${id}:effect-1`, `${id}:effect-2`], fromSource: true}, "each use ends the form before it");
  const bear = convertItem(doc("feat", "Shape-Shift", "shape-shift", {description: {value: "<p>Its game statistics are the same in each form.</p>"},
    activities: {a: activity("utility", {activation: {type: "bonus"}, target: self})}},
  [{_id: "bearform00000000", name: "Speed: Bear Form", transfer: true, disabled: true, statuses: [], changes: [
    {key: "system.attributes.movement.climb", mode: 4, value: "30"}]}]));
  assert.deepEqual(actions(bear)[0].system.definition.effects.map(effect => effect.name), ["Speed: Bear Form"]);
  const toad = convertItem(doc("feat", "Swallow", "swallow", {description: {value: "<p>The toad swallows a Medium or smaller target it is grappling. "
    + "While swallowed, the target has the Blinded and Restrained conditions, and it has Total Cover.</p>"}, activities: {a: activity("utility")}}));
  assert.deepEqual(actions(toad)[0].system.definition.effects.map(effect => [effect.conditionId, effect.maxSize]),
    [["coverTotal", "medium"], ["blinded", "medium"], ["restrained", "medium"]]);
  const elixir = convertItem(doc("consumable", "Elixir of Health", "elixir-of-health", {activities: {a: activity("utility", {target: self})}}));
  const drunk = actions(elixir)[0].system.definition;
  assert.deepEqual([drunk.effects.map(effect => effect.conditionId), drunk.ends], [["blinded", "deafened", "paralyzed", "poisoned"], {contagions: true}]);
});

test("Expeditious Retreat: its cast is a Dash and its marker; the Bonus Action Dash requires the marker and spends no slot", () => {
  const retreat = convertItem(doc("spell", "Expeditious Retreat", "expeditious-retreat", {level: 1, preparation: {mode: "prepared"},
    properties: ["concentration"], duration: {value: "10", units: "minute"}, activation: {type: "bonus"},
    description: {value: "<p>You take the Dash action, and until the spell ends, you can take that action again as a Bonus Action.</p>"},
    activities: {a: activity("utility", {activation: {type: "bonus"}})}}));
  const [cast, again] = actions(retreat);
  assert.deepEqual(cast.system.definition.effects.map(effect => effect.slug), ["dashing", "expeditious-retreat"]);
  assert.equal(cast.system.definition.effects[1].concentration, true);
  assert.deepEqual([again.name, again.system.definition.costs, again.system.definition.requires], ["Expeditious Retreat (Dash)",
    {allOf: [{capability: "bonus-action", amount: 1}]}, {hasCondition: "expeditious-retreat"}]);
  assert.equal(again.system.definition.configuration, undefined, "no slot");
  assert.deepEqual(realGapNotes(retreat.notes), []);
  valid(cast);
  valid(again);
  assert.equal(evaluatePredicate(again.system.definition.requires, {conditions: ["expeditious-retreat"]}).ok, true);
  assert.equal(evaluatePredicate(again.system.definition.requires, {conditions: []}).ok, false);
  // A Hide again keeps 2024 Hide's own place requirement beside the marker (Q118 (b) default).
  const veil = convertItem(doc("spell", "Veil Step", "veil-step", {level: 1, preparation: {mode: "prepared"}, duration: {value: "1", units: "minute"},
    activation: {type: "bonus"}, description: {value: "<p>You take the Hide action, and until the spell ends, you can take that action again as a "
      + "Bonus Action.</p>"}, activities: {a: activity("utility", {activation: {type: "bonus"}})}}));
  const [, hideAgain] = actions(veil);
  assert.deepEqual(hideAgain.system.definition.requires.all[1], {hasCondition: "veil-step"});
  assert.deepEqual(Object.keys(hideAgain.system.definition.requires.all[0]), ["any"], "Hide's own: Heavily Obscured or cover");
  valid(hideAgain);
});

test("a feature letting its creature Hide where 2024 Hide's own requirement would not is noted by hand (Naturally Stealthy)", () => {
  const stealthy = convertItem(doc("feat", "Naturally Stealthy", "naturally-stealthy", {description: {value: "<p>You can take the &amp;Reference[Hide] action "
    + "even when you are obscured only by a creature that is at least one size larger than you.</p>"}}));
  const mask = convertItem(doc("feat", "Mask of the Wild", "mask-of-the-wild", {description: {value: "<p>You can attempt to hide even when you are "
    + "only lightly obscured by foliage, heavy rain, falling snow, mist, and other natural phenomena.</p>"}}));
  for ( const result of [stealthy, mask] ) assert.deepEqual(realGapNotes(result.notes).map(noteReason), ["common action: what else its text adds (by hand)"]);
  assert.deepEqual(convertItem(doc("feat", "Lurker", "lurker", {description: {value: "<p>You take the Hide action.</p>"}})).notes, []);
});

test("Gloves of Missile Snaring take 1d10 + Dexterity off a ranged weapon's hit; Attack Deflection's +5 AC is read from its text", () => {
  const gloves = convertItem(doc("equipment", "Gloves of Missile Snaring", "gloves-of-missile-snaring", {activities: {a: activity("utility", {
    activation: {type: "reaction"}})}}));
  const snare = actions(gloves)[0];
  assert.deepEqual(snare.system.ruleElements.find(rule => rule.type === "Trigger").data.match, {phase: "before", targetTokenId: "{self}",
    tagsAll: ["hit", "ranged", "weapon"]});
  assert.equal(snare.system.definition.rider.reduceDamage.bonus.ability, "agility");
  const staff = convertItem(doc("weapon", "Quarterstaff of the Acrobat", "quarterstaff-of-the-acrobat", {description: {value: "<p>When you are hit by "
    + "an attack while holding the weapon, you can take a Reaction to twirl the weapon around you, gaining a +5 bonus to your Armor Class against "
    + "the triggering attack.</p>"}, activities: {a: activity("utility", {name: "Attack Deflection", activation: {type: "reaction"}})}}));
  const deflect = actions(staff)[0].system.definition;
  assert.equal(deflect.effects[0].ruleElements[0].data.value, 5);
});

test("where a creature stands: damage ending its turn in running water, an aura only underwater, a curse's damage outside water", () => {
  // A standalone Running Water trait: its damage is its activity's, its text an inline roll.
  const water = convertItem(doc("feat", "Running Water", "running-water", {description: {value: "<p>The [[lookup @name]] takes "
    + "[[/damage average activity=actdamage]] damage if it ends its turn in running water.</p>"},
    activities: {a: passive("damage", {name: "Damage", damage: {parts: [{bonus: "20", types: ["acid"]}]}})}}));
  const [river] = water.items[0].system.ruleElements;
  assert.deepEqual([river.type, river.data.event, river.data.predicate, river.data.action.damage[0].damageType, river.data.action.costs],
    ["Trigger", "turn.ended", {equals: {path: "environment.runningWater", value: true}}, "acid", {allOf: []}]);
  assert.deepEqual(water.notes, []);

  // Mucus Cloud: an end-of-turn Emanation save only while underwater; its curse's damage every 10 minutes out of water.
  const mucus = text => convertItem(doc("feat", "Mucus Cloud", "mucus-cloud", {description: {value: text}, activities: {
    a: passive("save", {target: {override: false, template: {type: "radius", size: "5"}, affects: {type: "creature"}},
      range: {units: "self", override: false}, save: {ability: ["con"], dc: {calculation: "", formula: "14"}}, damage: {parts: []},
      effects: [{_id: "cursedEffect0001", onSave: false}]}),
    b: passive("damage", {_id: "actoutside", name: "Damage: Outside Water", damage: {parts: [{number: 1, denomination: 12, types: ["acid"]}]}})}},
  [{_id: "cursedEffect0001", name: "Cursed", statuses: ["cursed"], changes: [], duration: {}}]));
  const said = "<p>While underwater, the [[lookup @name lowercase]]{monster} is surrounded by mucus.</p><p><em>Constitution Saving "
    + "Throw:</em> DC 14, each creature in a 5-ft Emanation originating from the [[lookup @name lowercase]]{monster} at the end of the "
    + "[[lookup @name lowercase]]{monster}'s turn. <em>Failure:</em> The target is cursed. Until the curse ends, the target's skin "
    + "becomes slimy, the target can breathe air and water, and it can't regain Hit Points unless it is underwater.</p><p>While the cursed "
    + "creature is outside a body of water, the creature takes [[/damage average activity=actoutside]] damage at the end of every 10 "
    + "minutes unless moisture is applied to its skin before those minutes have passed.</p>";
  const cloud = mucus(said);
  const [aura] = cloud.items[0].system.ruleElements;
  assert.deepEqual([aura.data.event, aura.data.around, aura.data.predicate], ["turn.ended", {radius: 5, affects: "others"},
    {equals: {path: "environment.water", value: true}}]);
  const [cursed, curse] = aura.data.action.effects;
  assert.deepEqual([cursed.conditionId, curse.type, curse.saveOutcomePolicy], ["cursed", "effect", "failure"]);
  const [interval] = curse.ruleElements;
  assert.deepEqual([interval.type, interval.data.event, interval.data.every, interval.data.predicate], ["Trigger", "time.elapsed",
    {value: 10, units: "minutes"}, {all: [{hasCondition: "cursed"}, {not: {equals: {path: "environment.water", value: true}}}]}]);
  assert.deepEqual(interval.data.action.damage.map(part => [part.damageType, part.expression]), [["acid", {type: "dice", number: 1, faces: 12}]]);
  assert.deepEqual(cloud.notes, ["interval: what else its description says is by hand (\"unless moisture is applied to its skin before those minutes have passed\")",
    "save: \"can't regain Hit Points unless it is underwater\" is by hand"], "no passive note left; what it can't do is by hand");
  assert.ok(evaluatePredicate(interval.data.predicate, {conditions: ["cursed"]}).ok, "cursed on dry land");
  assert.equal(evaluatePredicate(interval.data.predicate, {conditions: ["cursed"], environment: {water: true}}).ok, false, "in water");

  // Underwater and not Incapacitated: both.
  const both = mucus(said.replace("turn. ", "turn, unless the aboleth has the Incapacitated condition. "));
  assert.deepEqual(both.items[0].system.ruleElements[0].data.predicate, {all: [{missingCondition: "incapacitated"},
    {equals: {path: "environment.water", value: true}}]});
  // Any other "While" is not where it stands: still refused.
  const bloodied = mucus(said.replace("While underwater,", "While Bloodied,"));
  assert.equal(bloodied.items[0].system.ruleElements.some(rule => rule.data?.around), false);
  assert.ok(bloodied.notes.some(note => /"save" is passive or triggered/.test(note)));
  assert.ok(bloodied.notes.includes("\"Damage: Outside Water\" is passive or triggered: not automated"),
    "the interval damage its save did not carry keeps its note");
  // A save giving only how long it lasts (no condition to carry the damage): the damage keeps its note too.
  const unconditioned = convertItem(doc("feat", "Mucus Cloud", "mucus-cloud", {description: {value: said}, activities: {
    a: passive("save", {target: {override: false, template: {type: "radius", size: "5"}, affects: {type: "creature"}},
      range: {units: "self", override: false}, save: {ability: ["con"], dc: {calculation: "", formula: "14"}}, damage: {parts: []},
      effects: [], duration: {value: "1", units: "hour"}}),
    b: passive("damage", {_id: "actoutside", name: "Damage: Outside Water", damage: {parts: [{number: 1, denomination: 12, types: ["acid"]}]}})}}));
  assert.equal(JSON.stringify(unconditioned.items).includes("interval-damage"), false);
  assert.ok(unconditioned.notes.includes("\"Damage: Outside Water\" is passive or triggered: not automated"));
});

test("a check that only tells an illusion for what it is is narrative; one whose success also ends the spell is not", () => {
  const study = text => convertItem(doc("spell", "Silent Image", "silent-image", {level: 1, description: {value: `<p>${text}</p>`},
    activities: {a: passive("check", {name: "Study"})}})).notes;
  assert.deepEqual(study("A creature that takes a Study action to examine the image can determine that it is an illusion with a successful check against your spell save DC."),
    ["\"Study\" is passive or triggered (narrative): not automated"]);
  assert.deepEqual(study("A creature that hears it can tell they are imitations with a successful DC 14 Wisdom (Insight) check."),
    ["\"Study\" is passive or triggered (narrative): not automated"]);
  assert.deepEqual(study("The target can make a check against your spell save DC. If it succeeds, it can determine that the phantasm is an illusion, and the spell ends."),
    ["\"Study\" is passive or triggered: not automated"], "its success ends the spell: a real gap");
});

test("an enchantment that only makes its base item into the document it is on leaves nothing by hand", () => {
  const plate = (...args) => platedItem(...args).notes;
  const platedItem = (changes, riders={activity: ["actutility"], effect: [], item: []}) => convertItem(doc("equipment", "Dwarven Plate", "dwarven-plate",
    {type: {value: "heavy"}, armor: {value: 18, magicalBonus: 2}, rarity: "veryRare", properties: ["mgc"],
      description: {value: "<p>While wearing this armor, you gain a +2 bonus to Armor Class.</p>"},
      activities: {a: activity("utility", {name: "Reduce Unwilling Movement", activation: {type: "reaction"}}),
        b: passive("enchant", {name: "Dwarven Plate", effects: [{_id: "dwarvenench00000", riders}]})}},
    [{_id: "dwarvenench00000", name: "Dwarven Plate", type: "enchantment", disabled: true, transfer: true, system: {changes: changes.map(([key, value, type="override"]) =>
      ({key, value, type}))}}]));
  const restated = [["name", "Dwarven {}"], ["system.rarity", "veryRare"], ["system.armor.magicalBonus", 2], ["system.properties", "mgc"]];
  const noted = "\"Dwarven Plate\" is passive or triggered: not automated";
  assert.equal(plate(restated).includes(noted), false);
  // Nor a made-from template (its +2 as dnd5e writes it: an upgrade): that would be a second +2 on the armor's own.
  const upgraded = [...restated.slice(0, 2), ["system.armor.magicalBonus", 2, "upgrade"], ["system.properties", "mgc", "add"]];
  assert.equal(plate(upgraded).includes(noted), false);
  assert.equal(actions(platedItem(upgraded)).some(item => item.system.definition.enchant), false, "no template Action");
  assert.ok(plate([...restated.slice(0, 2), ["system.armor.magicalBonus", 3]]).includes(noted), "a value the document lacks");
  assert.ok(plate(restated, {activity: [], effect: ["other"], item: []}).includes(noted), "an effect it brings along");

  // A weapon's bonus whose riders name nothing is read only by its own attacks (its attack is no made-from item's: see the
  // next test), and an enchantment that is all there is leaves its text by hand (Moon-Touched Sword's light).
  const sword = (name, magicalBonus, changes, others={}) => convertItem(doc("weapon", name, "magic-sword", {magicalBonus, properties: ["mgc"],
    rarity: "rare", description: {value: "<p>You gain a +1 bonus to attack rolls and damage rolls made with this magic weapon. In Darkness, it sheds Bright Light in a 15-foot radius.</p>"},
    activities: {...others, b: passive("enchant", {name, effects: [{_id: "swordenchant0000", riders: {activity: [], effect: [], item: []}}]})}},
  [{_id: "swordenchant0000", name, type: "enchantment", disabled: true, transfer: true, system: {changes: changes.map(([key, value]) =>
    ({key, value, type: "override"}))}}])).notes;
  const giant = sword("Giant Slayer", 1, [["name", "Giant Slayer {}"], ["system.properties", "mgc"], ["system.magicalBonus", 1]],
    {a: activity("attack", {name: "Attack vs Giant", attack: {type: {value: "melee", classification: "weapon"}}})});
  assert.ok(giant.includes("\"Giant Slayer\" is passive or triggered: not automated"), "no attack of its own gives the +1");
  assert.ok(sword("Moon-Touched Sword", null, [["name", "Moon-Touched {}"], ["system.rarity", "rare"], ["system.properties", "mgc"]])
    .includes("\"Moon-Touched Sword\" is passive or triggered: not automated"), "nothing else carries its light");
});

// A magic item made from a base item: its one enchantment, which dnd5e leaves no activation, carries every other activity.
const madeFrom = ({name="Test Blade", identifier="test-blade", type="weapon", effects, others={}, activation="",
  text="When you hit a creature with an attack using this magic weapon, the target must succeed on a DC 15 Constitution saving throw or be "
    + "unable to regain Hit Points."}) => doc(type, name, identifier, {
  properties: ["mgc"], description: {value: `<p>${text}</p>`},
  activities: {...others, e: passive("enchant", {_id: "actenchant", name, activation: {type: activation, override: false},
    effects: effects.filter(entry => !entry.type).map(({_id, riders}) => ({_id, riders: {activity: Object.values(others).map(entry => entry._id), effect: [], item: [], ...riders}}))})}},
effects.map(({_id, name: effectName=name, changes, type: effectType="enchantment"}) => ({_id, name: effectName, type: effectType, transfer: true,
  system: {changes: changes.map(([key, value, changeType="override"]) => ({key, value, type: changeType}))}})));
const enchantOf = result => actions(result).find(item => item.system.definition.enchant)?.system.definition ?? null;

test("a magic item made from a base item is its enchantment's template, with what its enchantment carries", () => {
  const bonus = [["name", "{} of Testing"], ["system.properties", "mgc", "add"], ["system.magicalBonus", 2, "upgrade"], ["system.attunement", "required"]];
  const luck = passive("utility", {_id: "actluck", name: "Luck"});
  const wish = activity("utility", {_id: "actwish", name: "Wish", activation: {type: "action"}});
  const blade = convertItem(madeFrom({effects: [{_id: "bladeenchant0000", changes: bonus}], others: {a: luck, b: wish}}));
  const enchant = enchantOf(blade);
  assert.deepEqual([enchant.costs, enchant.configuration[0].optionsFrom, enchant.enchant.limit],
    [{allOf: []}, {type: "gear", kinds: ["weapon"]}, {type: "constant", value: 1}]);
  assert.deepEqual(enchant.enchant.effects[0].ruleElements.map(rule => [rule.data.domains[0], rule.data.value, rule.predicate.tagsAny[0]]),
    [["attack", 2, "weapon:{{host}}"], ["damage", 2, "weapon:{{host}}"]]);
  assert.equal(blade.notes.includes("\"Test Blade\" is passive or triggered: not automated"), false);
  // A base weapon has no attunement of its own: its binding is attuned (Q43 (b)), and what it carries is its binding's, so
  // it goes to whoever holds the bound weapon (grantedActions, gated by the engine on that weapon's binding), with no
  // standalone Item of its own.
  assert.equal(enchant.enchant.attunement, true);
  assert.equal(actions(blade).some(item => item.name.includes("Wish")), false, "no standalone Wish");
  const [carried] = enchant.enchant.effects[0].grantedActions;
  assert.equal(carried.name.includes("Wish"), true);
  assert.deepEqual(carried.system.definition.costs.allOf[0], {capability: "action", amount: 1}, "it keeps its cost");
  assert.equal(carried.system.definition.requires, undefined, "not the creature-wide gate");
  assert.equal("_id" in carried, false, "its old id goes with its Item");
  valid(carried);
  assert.ok(blade.notes.includes("\"Luck\" is passive or triggered: not automated"), "its other activities stay its own");
  valid(actions(blade).find(item => item.system.definition.enchant));
  // Not one with an activation of its own (an Oathbow's), nor one whose riders leave an activity out.
  assert.equal(enchantOf(convertItem(madeFrom({effects: [{_id: "bladeenchant0000", changes: bonus, riders: {activity: []}}], others: {a: luck}}))), null);
  // Yet an Oathbow's binding, which needs attunement, gates what the bow carries as a template's does (Swear Oath).
  const oathDoc = madeFrom({name: "Test Bow", identifier: "test-bow", activation: "action",
    effects: [{_id: "bladeenchant0000", changes: bonus}], others: {b: wish}});
  oathDoc.system.attunement = "required";
  const oath = convertItem(oathDoc);
  assert.equal(enchantOf(oath).enchant.attunement, true);
  assert.deepEqual(actions(oath).find(item => item.name.includes("Wish")).system.definition.requires,
    {equals: {path: "enchantments.test-bow", value: true}});
  // Flame Tongue's attunement sits on a template restating the weapon itself, beside Engulf in Flames: Engulf's binding
  // stands for the item, so it carries the attunement, and nothing is noted.
  const flameDoc = doc("weapon", "Test Blade", "test-blade", {attunement: "required", properties: ["mgc"], activities: {
    t: passive("enchant", {_id: "acttemplate", name: "Test Blade", effects: [{_id: "templateenchant0", riders: {activity: ["actengulf"], effect: [], item: []}}]}),
    e: activity("enchant", {_id: "actengulf", name: "Engulf", activation: {type: "bonus", override: false}, restrictions: {type: "weapon"},
      effects: [{_id: "ablazeenchant000", riders: {activity: [], effect: [], item: []}}]})}}, [
    {_id: "templateenchant0", name: "Test Blade", type: "enchantment", system: {changes: [{key: "name", value: "Test Blade {}", type: "override"},
      {key: "system.properties", value: "mgc", type: "add"}, {key: "system.attunement", value: "required", type: "override"}]}},
    {_id: "ablazeenchant000", name: "Ablaze", type: "enchantment", system: {changes: [{key: "system.damage.parts", value: [["2d6", "fire"]], type: "add"}]}}]);
  const flame = convertItem(flameDoc);
  assert.equal(enchantOf(flame).enchant.attunement, true);
  assert.equal(flame.notes.includes("Test Blade: Requires Attunement is by hand"), false);
  // Without the template's attunement, nothing carries it.
  flameDoc.effects[0].system.changes.pop();
  assert.equal("attunement" in enchantOf(convertItem(flameDoc)).enchant, false);
  // An attunement no enchantment restates converts to nothing on its binding, which is noted.
  const tongueDoc = madeFrom({activation: "bonus", effects: [{_id: "bladeenchant0000", changes: bonus.slice(0, 3)}]});
  tongueDoc.system.attunement = "required";
  const tongue = convertItem(tongueDoc);
  assert.equal("attunement" in enchantOf(tongue).enchant, false);
  assert.ok(tongue.notes.includes("Test Blade: Requires Attunement is by hand"));
  assert.equal(oath.notes.includes("Test Bow: Requires Attunement is by hand"), false, "not when its binding carries it");

  // What its enchantment brings along rides on it, not on the gear (Luck Blade's +1 to saves; a Rod of the Pact Keeper's
  // +1, +2 or +3, one of them, never all three on the rod at once).
  const tier = value => ({_id: `pactkeeper${value}000000`, name: `Pact Keeper +${value}`, changes: [["name", `{} +${value}`],
    ["system.rarity", ["uncommon", "rare", "veryRare"][value - 1]], ["system.attunement", "required"]],
    riders: {effect: [`pactbonus${value}0000000`]}});
  const bonusOf = value => ({_id: `pactbonus${value}0000000`, name: `Pact Keeper Bonus: +${value}`, type: "base",
    changes: [["system.bonuses.rsak.attack", value, "add"], ["system.bonuses.spell.dc", value, "add"]]});
  const rod = convertItem(madeFrom({name: "Test Rod", identifier: "test-rod", type: "equipment", effects: [tier(1), tier(2), tier(3), bonusOf(1),
    bonusOf(2), bonusOf(3)], others: {a: activity("utility", {_id: "actregain", name: "Regain Spell Slot"})}}));
  const rodEnchant = enchantOf(rod);
  assert.deepEqual(rodEnchant.configuration.find(choice => choice.id === "enchantment").options.map(option => [option.label, option.rarity]),
    [["Pact Keeper +1", "uncommon"], ["Pact Keeper +2", "rare"], ["Pact Keeper +3", "veryRare"]], "each tier its rarity (Q44)");
  // Gear: its own attunement, which its granted Actions already need; no second one on the binding, nor a binding gate.
  assert.equal("attunement" in rodEnchant.enchant, false);
  assert.equal(actions(rod).find(item => item.name.includes("Regain")).system.definition.requires, undefined);
  assert.deepEqual(rodEnchant.enchant.effects.map(effect => effect.ruleElements.map(rule => rule.data.value)), [[1, 1], [2, 2], [3, 3]]);
  assert.deepEqual(rod.items.find(item => item.type === "gear").system.ruleElements, [], "none of them is the rod's own");

  // A feature's lone enchantment of a weapon (Blessing of Weapon Enhancement): a template too.
  const blessing = convertItem(doc("feat", "Test Blessing", "test-blessing", {activities: {e: passive("enchant", {restrictions: {type: "weapon"},
    effects: [{_id: "blessingench0000"}]})}}, [{_id: "blessingench0000", name: "Test Blessing", type: "enchantment",
    system: {changes: [{key: "system.magicalBonus", value: 1, type: "upgrade"}]}}]));
  assert.deepEqual([enchantOf(blessing).configuration[0].optionsFrom, enchantOf(blessing).enchant.limit],
    [{type: "gear", kinds: ["weapon"]}, {type: "constant", value: 1}], "no magical key without its text's word");

  // The qualifiers a template can't read are noted (Rod of the Pact Keeper's); "one nonmagical weapon" is read (Q45).
  const pact = convertItem(madeFrom({name: "Rod of the Pact Keeper", identifier: "rod-of-the-pact-keeper", type: "equipment",
    effects: [tier(1), bonusOf(1)], others: {a: passive("utility", {_id: "actregain", name: "Regain Spell Slot"})}}));
  assert.ok(pact.notes.includes("Rod of the Pact Keeper: Warlock spells only is by hand"));
  const enhance = convertItem(doc("feat", "Blessing of Weapon Enhancement", "blessing-of-weapon-enchantment", {activities: {e: passive("enchant",
    {name: "Enhance Weapon", restrictions: {type: "weapon"}, effects: [{_id: "blessingench0000"}]})},
  description: {value: "<p>You can use a Magic action to touch one nonmagical weapon.</p>"}}, [{_id: "blessingench0000",
    name: "Blessing", type: "enchantment", system: {changes: [{key: "system.magicalBonus", value: 1, type: "upgrade"}]}}]));
  assert.deepEqual(enchantOf(enhance).configuration[0].optionsFrom, {type: "gear", kinds: ["weapon"], magical: false});
  assert.ok(!enhance.notes.some(note => /nonmagical/u.test(note)), "no longer by hand");
  valid(actions(enhance).find(item => item.system.definition.enchant));
});

test("an enchantment already applied to a stat block's weapon is the weapon's own +N and magic (gap read-restated)", () => {
  const applied = (name, changes, extra={}) => ({_id: `${name.replace(/\W/g, "")}`.padEnd(16, "0").slice(0, 16), name, type: "enchantment",
    transfer: true, system: {changes: changes.map(([key, value, type="add"]) => ({key, value, type}))}, ...extra});
  const plus = bonus => applied(`Weapon +${bonus}`, [["name", `{} +${bonus}`, "override"], ["system.magicalBonus", bonus],
    ["system.rarity", "rare", "override"], ["system.description.value", "<p>More words.</p>"], ["system.properties", "mgc"]]);
  const horn = (effects, system={}) => doc("weapon", "Test Horn", "test-horn", {properties: ["ver"],
    damage: {base: {number: 1, denomination: 8, types: ["piercing"], custom: {enabled: false}}}, ...system,
    activities: {a: activity("attack", {attack: {type: {value: "melee", classification: "weapon"}}, damage: {includeBase: true, parts: []}})}},
    effects);
  const read = document => {
    const folded = foldAppliedEnchantments(document);
    return folded === document ? null : {magicalBonus: folded.system.magicalBonus, armor: folded.system.armor?.magicalBonus,
      properties: folded.system.properties, effects: folded.effects.length};
  };
  assertReads(read, {reads: [
    {name: "a +2 added", text: horn([plus(2)]), expected: {magicalBonus: 2, armor: undefined, properties: ["ver", "mgc"], effects: 0}},
    {name: "an upgrade keeps the higher", text: horn([applied("Up", [["system.magicalBonus", 1, "upgrade"]])], {magicalBonus: 2}),
      expected: {magicalBonus: 2, armor: undefined, properties: ["ver"], effects: 0}},
    {name: "armor", text: doc("equipment", "Test Plate", "test-plate", {armor: {value: 18}}, [applied("Armor +1",
      [["system.armor.magicalBonus", 1, "upgrade"], ["system.price.value", 100]])]),
    expected: {magicalBonus: undefined, armor: 1, properties: [], effects: 0}}],
  misses: [
    {name: "a change it can't fold (a Damaged -1)", text: horn([applied("Damaged", [["activities[attack].attack.bonus", -1]])])},
    {name: "one its own activity applies (a template)", text: doc("weapon", "Test Template", "test-template",
      {activities: {e: passive("enchant", {effects: [{_id: "Weapon10000000000"}]})}}, [{...plus(1), _id: "Weapon10000000000"}])},
    {name: "a property removal (a stat block spell's Spell Changes)", text: doc("spell", "Test Spell", "test-spell",
      {properties: ["vocal", "somatic", "material"]}, [applied("Spell Changes", [["system.properties", "-material"]])])},
    {name: "a +N with a property removal", text: horn([applied("Mixed", [["system.magicalBonus", 1], ["system.properties", "-ver"]])])},
    {name: "a disabled one", text: horn([{...plus(1), disabled: true}])},
    {name: "a base effect", text: horn([{...plus(1), type: "base"}])}]});

  const converted = convertItem(horn([plus(2)]), {creature: {name: "Goat", itemNames: {}, modifier: () => 3, proficiency: 3, challenge: 5,
    passive: () => 10}});
  assert.deepEqual(converted.notes, [], "nothing by hand: no name, rarity, text, bonus or properties change noted");
  const [first] = actions(converted);
  assert.ok(first.system.definition.tags.includes("magical"));
  // Each attack's own +2 alone (its Versatile two-handed copy too): no enchantment rule for whoever holds it.
  assert.deepEqual(converted.items.map(item => (item.system.ruleElements ?? []).map(rule => [rule.id, rule.data.value])),
    [[["magic-attack", 2], ["magic-damage", 2]], [["magic-attack", 2], ["magic-damage", 2]]]);
});

test("a poisoner's dose applied to a weapon is a coat spending a dose, its save DC's ability picked as used; its poison ignores Resistance", () => {
  assertReads(ignoredResistanceOf, {reads: [
    {text: "When you make a damage roll that deals Acid damage, it ignores Resistance to Acid damage.", expected: "acid"},
    {text: "when you make a damage roll that deals poison damage, it ignores resistance to poison damage", expected: "poison"}],
  misses: [{text: "The blade ignores Resistance to Slashing damage."},
    {text: "When you make a damage roll that deals Fire damage, it ignores Resistance to Cold damage."},
    {text: "When you make a damage roll that deals Sonic damage, it ignores Resistance to Sonic damage."}]});
  // Synthetic wording and dnd5e's shape: a brew refilling the feat's uses, an enchantment of two options each riding its save.
  const save = (id, name, calculation) => passive("save", {_id: id, name, consumption: {targets: [{type: "activityUses", value: "1"}]},
    uses: {spent: 0, max: "1", recovery: []}, target: {override: false, template: {}, affects: {count: "1", type: "creature"}},
    damage: {onSave: "none", parts: [{number: 2, denomination: 8, types: ["poison"]}]}, save: {ability: "con", dc: {calculation, formula: ""}}});
  const feat = text => doc("feat", "Test Venomcraft", "test-venomcraft", {uses: {max: "@prof", spent: 0, recovery: []}, description: {value: text},
    activities: {
      a: activity("utility", {_id: "actbrew00000000", name: "Brew", activation: {type: "hour", value: 1}, consumption: {targets: [{type: "itemUses", value: "-@prof"}]}}),
      b: activity("enchant", {_id: "actapply0000000", name: "Apply Dose", activation: {type: "bonus"},
        effects: [{_id: "venomdex00000000", riders: {activity: ["actsavedex00000"]}}, {_id: "venomint00000000", riders: {activity: ["actsaveint00000"]}}]}),
      c: save("actsavedex00000", "Dose Save (Dexterity)", "dex"), d: save("actsaveint00000", "Dose Save (Intelligence)", "int")}},
  [{_id: "venomdex00000000", name: "Dosed (Dex)", type: "enchantment", system: {changes: [{key: "name", value: ", Dosed", type: "add"}]}},
    {_id: "venomint00000000", name: "Dosed (Int)", type: "enchantment", system: {changes: [{key: "name", value: ", Dosed", type: "add"}]}}]);
  const potent = "<p>When you make a damage roll that deals Poison damage, it ignores Resistance to Poison damage.</p>";
  const words = "<p>As a Bonus Action you may apply a poison dose to a weapon you hold. Struck by it, a creature must succeed on a "
    + "Constitution saving throw or take 2d8 Poison damage and have the Poisoned condition until the end of your next turn.</p>";
  const fixed = "<p>The DC adds the modifier of the ability increased by this feat.</p>";
  const venom = convertItem(feat(potent + words + fixed));
  // Its increase known, the DC is of the ability the owner raised, and nothing is picked.
  const raising = feat(potent + words + fixed);
  raising.system.type = {value: "feat"};
  raising.system.advancement = {a: {type: "AbilityScoreImprovement", configuration: {points: 1, cap: 1, locked: ["str", "con", "wis", "cha"]}}};
  const known = actions(convertItem(raising)).find(item => item.name === "Test Venomcraft (Apply Dose)").system.definition;
  assert.equal(known.configuration, undefined);
  assert.deepEqual(known.effects[0].ruleElements[0].data.action.save.dc.valueExpression.terms.at(-1),
    {type: "max", onlyIncreased: true, terms: ["agility", "intellect"].map(ability => ({type: "ability-modifier", ability}))});
  const picked = "coat: picking the save DC of the ability this feat increased is by hand";
  assert.ok(venom.notes.includes(picked), "the feat's own ability is the player's pick");
  assert.equal(convertItem(feat(potent + words)).notes.includes(picked), false, "no note when the options are free");
  const apply = actions(venom).find(item => item.name === "Test Venomcraft (Apply Dose)");
  valid(apply);
  const coat = apply.system.definition;
  assert.deepEqual(coat.costs.allOf, [{capability: "bonus-action", amount: 1}, {capability: "test-venomcraft", amount: 1}], "a dose spent");
  assert.deepEqual(coat.configuration[0].options.map(option => [option.label, option.value]),
    [["Dose Save (Dexterity)", "effect-1"], ["Dose Save (Intelligence)", "effect-2"]]);
  assert.deepEqual(coat.configuration[0].effects, [{type: "keepEffect", effectIds: ["effect-1", "effect-2"]}]);
  const strikes = coat.effects.map(effect => effect.ruleElements[0].data);
  assert.deepEqual(strikes.map(strike => [strike.event, strike.action.id, strike.action.save.dc.valueExpression.terms.at(-1).ability]),
    [["attack.hit", "action:srd-test-venomcraft-apply-dose:coat", "agility"], ["attack.hit", "action:srd-test-venomcraft-apply-dose:coat-2", "intellect"]]);
  assert.deepEqual(strikes[1].action.effects.map(effect => [effect.conditionId, effect.duration.expiry]), [["poisoned", "sourceTurnEnd"]]);
  assert.deepEqual(coat.effects.map(effect => effect.endsWhen), ["hits", "hits"]);
  assert.equal(venom.notes.some(note => note.includes("Dose Save")), false, "its saves are the coat's");
  assert.deepEqual(venom.items.filter(item => item.type === "feature").map(item => item.system.ruleElements.map(rule => rule.data)),
    [[{outcome: "ignore-resistance", domains: ["damage"], damageTypes: ["poison"]}]], "beside its Actions");
  // Without the coating wording (or the potent sentence) the enchantment and saves stay as they were.
  const plain = convertItem(feat("<p>As a Bonus Action you may etch a sigil onto a weapon you hold.</p>"));
  assert.equal(actions(plain).find(item => item.name === "Test Venomcraft (Apply Dose)").system.definition.effects, undefined);
  assert.ok(plain.notes.includes("\"Dose Save (Dexterity)\" is passive or triggered: not automated"));
  assert.equal(plain.items.some(item => item.type === "feature"), false);
  // 2014 wording with no enchantment: no use applies its dose, so its save stays by hand; its potent poison is the feature's.
  const old = convertItem(doc("feat", "Test Venomcraft", "test-venomcraft", {description: {value: potent.toLowerCase() + words},
    activities: {a: passive("save", {save: {ability: ["con"], dc: {calculation: "", formula: "14"}},
      damage: {onSave: "half", parts: [{number: 2, denomination: 8, types: ["poison"]}]}})}}));
  assert.deepEqual(old.items.map(item => [item.type, item.system.ruleElements.map(rule => rule.data.outcome)]), [["feature", ["ignore-resistance"]]]);
  assert.ok(old.notes.some(note => note.includes("is passive or triggered")));
});

test("a template's later enchantment that only adds to its name is an add-on by hand, not a choice (Hammer of Thunderbolts)", () => {
  const hammer = convertItem(madeFrom({name: "Test Hammer", identifier: "test-hammer", effects: [
    {_id: "hammerenchant000", changes: [["system.magicalBonus", 1, "upgrade"]]},
    {_id: "hammerbane000000", name: "Test Bane", changes: [["name", ", Bane", "add"]], riders: {effect: ["hammermight00000"]}},
    {_id: "hammermight00000", name: "Might", type: "base", changes: [["system.abilities.str.value", 4, "add"]]}],
  others: {a: activity("attack", {_id: "acthurl", name: "Hurl", attack: {type: {value: "ranged", classification: "weapon"}}})}}));
  const enchant = enchantOf(hammer);
  assert.equal(enchant.configuration.some(choice => choice.id === "enchantment"), false, "one enchantment, no choice");
  assert.deepEqual(enchant.enchant.effects.map(effect => effect.ruleElements.map(rule => rule.type)), [["Modifier", "Modifier"]]);
  assert.ok(hammer.notes.includes("enchant: \"Test Bane\" (an add-on its text conditions) is by hand"));
  // Its Hurl is its binding's, handed over with the bound hammer, not an Item of its own.
  assert.deepEqual(enchant.enchant.effects[0].grantedActions.map(entry => [entry.name, entry.system.definition.attack?.type]),
    [["Test Hammer (Hurl)", "ranged"]]);
  assert.equal(actions(hammer).some(item => item.name.includes("Hurl")), false);
  // Not on an enchantment that is no template (a feat's activated choice of two: Poisoner's).
  const choice = convertItem(doc("feat", "Test Coating", "test-coating", {activities: {e: activity("enchant", {activation: {type: "bonus", override: false},
    effects: [{_id: "coatingdex000000"}, {_id: "coatingint000000"}]})}}, [
    {_id: "coatingdex000000", name: "Coated", type: "enchantment", system: {changes: [{key: "system.magicalBonus", value: 1, type: "upgrade"}]}},
    {_id: "coatingint000000", name: "Coated (Int)", type: "enchantment", system: {changes: [{key: "name", value: " (Int)", type: "add"}]}}]));
  assert.equal(choice.notes.some(note => note.includes("an add-on")), false);
});

test("what an enchantment's rider changes that converts to nothing is noted, once though two options share it", () => {
  const blade = convertItem(madeFrom({effects: [{_id: "bladeenchant0000", name: "+1", changes: [["system.magicalBonus", 1, "upgrade"]], riders: {effect: ["bladerider000000"]}},
    {_id: "bladeenchant0002", name: "+2", changes: [["system.magicalBonus", 2, "upgrade"]], riders: {effect: ["bladerider000000"]}},
    {_id: "bladerider000000", name: "Rider", type: "base", changes: [["system.bonuses.abilities.save", 1, "add"], ["system.attributes.unknown", 1, "add"]]}],
  others: {a: passive("utility", {_id: "actother", name: "Other"})}}));
  assert.deepEqual(enchantOf(blade).enchant.effects[0].ruleElements.at(-1).data.domains, ["save"], "it rides the enchantment");
  assert.equal(blade.notes.filter(note => note === "effect: \"Rider\" change system.attributes.unknown (add) not converted").length, 1);
});

test("a magic weapon's own save answers the hits its enchantment's extra damage rode, with no choice (Sword of Wounding)", () => {
  const save = (data={}) => passive("save", {_id: "actwound", name: "Wounding Save", effects: [{_id: "woundedeffect000"}],
    save: {ability: ["con"], dc: {calculation: "", formula: "15"}}, damage: {parts: []}, ...data});
  const wounding = (riders, data) => {
    const document = madeFrom({name: "Test Wounding", identifier: "test-wounding", effects: [{_id: "woundenchant0000",
      changes: [["system.damage.parts", [["2d6", "necrotic"]], "add"]], riders}], others: {a: save(data)}});
    document.effects.push({_id: "woundedeffect000", name: "Wounded and Cannot Heal", type: "base", transfer: false, system: {changes: []}});
    return actions(convertItem(document)).find(item => item.system.definition.save);
  };
  const rider = wounding();
  assert.deepEqual(rider.system.ruleElements.find(rule => rule.type === "Trigger").data.match.tagsAll, ["extra:test-wounding-damage"]);
  assert.equal(rider.system.ruleElements.find(rule => rule.type === "Trigger")?.data.policy, "always");
  assert.deepEqual(rider.system.definition.effects[0].ruleElements, [{schemaVersion: 1, id: "no-healing", type: "ResourceCap",
    data: {resources: ["healing"], maximum: 0}}], "unable to regain Hit Points");
  assert.equal(wounding(undefined, {consumption: {targets: [{type: "itemUses", value: "1"}]}}).system.ruleElements.find(rule => rule.type === "Trigger")?.data.policy, undefined,
    "one that spends something is asked");
  assert.deepEqual(wounding({activity: []}).system.ruleElements.find(rule => rule.type === "Trigger").data.match.tagsAll, [],
    "no enchantment carries it: any hit, as before");
});

test("a slayer's weapon deals its extra dice to its creature type (Giant Slayer, Dragon Slayer); Attack vs Giant is its own", () => {
  const text = "When you hit a Giant with this weapon, the Giant takes an extra 2d6 damage of the weapon’s type and must succeed on a DC 15 "
    + "Strength saving throw or have the Prone condition.";
  const giant = convertItem(madeFrom({name: "Giant Slayer", identifier: "giant-slayer", text, effects: [{_id: "giantenchant0000",
    changes: [["system.magicalBonus", 1, "upgrade"]]}], others: {a: activity("attack", {_id: "actgiant", name: "Attack vs Giant",
    attack: {type: {value: "melee", classification: "weapon"}}})}}));
  assert.deepEqual(actions(giant).map(item => item.name), ["Giant Slayer"], "its Attack vs Giant is gone");
  const extra = enchantOf(giant).enchant.effects[0].ruleElements.find(rule => rule.type === "ExtraDamage");
  assert.deepEqual([extra.data.expression, extra.data.damageType], [{type: "dice", number: 2, faces: 6}, undefined]);
  const of = targetType => ({tags: ["weapon:sword"], attack: {targetType}});
  const bound = JSON.parse(JSON.stringify(extra.predicate).replaceAll("{{host}}", "sword"));
  assert.deepEqual([evaluatePredicate(bound, of("giant")).ok, evaluatePredicate(bound, of("dragon")).ok], [true, false]);
  assert.equal(giant.notes.some(note => note.startsWith("Giant Slayer")), false, "its save is its hit rider (W2)");
  // A save its enchantment carries answers the hits its text's extra damage rode: only a Giant's.
  const prone = convertItem(madeFrom({name: "Giant Slayer", identifier: "giant-slayer", text, effects: [{_id: "giantenchant0000",
    changes: [["system.magicalBonus", 1, "upgrade"]]}], others: {a: passive("save", {_id: "actprone", name: "Prone Save",
    save: {ability: ["str"], dc: {calculation: "", formula: "15"}}, damage: {parts: []}})}}));
  assert.equal(actions(prone).some(item => item.system.definition.save), false, "its passive save is its binding's inline rider (W2)");
  assert.deepEqual(actions(prone).flatMap(item => item.system.ruleElements).find(rule => rule.type === "Trigger").data.match.tagsAll,
    ["extra:giant-slayer-giant"]);
  const dragon = convertItem(doc("weapon", "Dragon Slayer", "dragon-slayer", {activities: {e: activity("enchant", {effects: [{_id: "dragonenchant000"}]})}},
    [{_id: "dragonenchant000", name: "Dragon Slayer", type: "enchantment", system: {changes: [{key: "system.magicalBonus", value: 1, type: "upgrade"}]}}]));
  assert.deepEqual(enchantOf(dragon).enchant.effects[0].ruleElements.find(rule => rule.type === "ExtraDamage").predicate.all[1],
    {equals: {path: "attack.targetType", value: "dragon"}});
});

test("maximizesAgainstObjects: \"attack an object ... maximize your weapon damage dice\" is its binding's RollOutcome maximum against an object", () => {
  assertReads(maximizesAgainstObjects, {
    reads: [{name: "SRD 5.2", text: "When you attack an object with this magic weapon and hit, maximize your weapon damage dice against "
      + "the target.", expected: true},
    {name: "2014", text: "When you attack an object with this magic sword and hit, maximize your weapon damage dice against the target.",
      expected: true}],
    misses: [{name: "a creature's 20", text: "When you attack a creature with this weapon and roll a 20 on the d20 for the attack roll, "
      + "that target takes an extra 14 Slashing damage."},
    {name: "maximized without an object", text: "When you hit with this weapon, maximize your weapon damage dice."}]});
  const words = "When you attack an object with this magic weapon and hit, maximize your weapon damage dice against the target.";
  const sharp = convertItem(doc("weapon", "Sword of Sharpness", "sword-of-sharpness", {description: {value: `<p>${words}</p>`},
    activities: {e: activity("enchant", {name: "Sword of Sharpness", effects: [{_id: "sharpenchant0000"}]})}},
  [{_id: "sharpenchant0000", name: "Sword of Sharpness", type: "enchantment", system: {changes: []}}]));
  const rule = enchantOf(sharp).enchant.effects[0].ruleElements.find(entry => entry.type === "RollOutcome");
  assert.deepEqual([rule.id, rule.data], ["sword-of-sharpness-object-maximum", {domains: ["damage.weapon"], outcome: "maximum"}]);
  const bound = JSON.parse(JSON.stringify(rule.predicate).replaceAll("{{host}}", "sword"));
  const of = (targetType, tags=["weapon:sword"]) => ({tags, attack: {targetType}});
  assert.deepEqual([of("object"), of("humanoid"), of("object", ["weapon:axe"])].map(context => evaluatePredicate(bound, context).ok),
    [true, false, false], "an object, with this weapon");
  assert.ok(!sharp.notes.some(note => note.includes("against an object")), "no by-hand note");
  // A weapon of its own (not a template): the rule rides its attack.
  const own = convertItem(doc("weapon", "Test Blade", "test-blade", {description: {value: `<p>${words.replace("magic weapon", "magic sword")}</p>`},
    type: {value: "martialM", baseItem: "longsword"}, damage: {base: {number: 1, denomination: 8, types: ["slashing"]}},
    activities: {a: activity("attack", {attack: {type: {value: "melee", classification: "weapon"}}, damage: {includeBase: true, parts: []}})}}));
  assert.deepEqual(actions(own)[0].system.ruleElements.find(entry => entry.type === "RollOutcome")?.predicate,
    {equals: {path: "attack.targetType", value: "object"}});
});

test("dnd5e's critical damage bonus is extra damage on a 20 when its text says \"roll a 20\" (Q84), else noted", () => {
  const text = words => ({value: `<p>You gain a +3 bonus to attack rolls and damage rolls made with this magic weapon. ${words}</p>`});
  const enchanted = (name, identifier, words, changes) => convertItem(doc("weapon", name, identifier, {description: text(words),
    activities: {e: activity("enchant", {name, effects: [{_id: "critenchant00000"}]})}},
  [{_id: "critenchant00000", name, type: "enchantment", system: {changes: changes.map(([key, value, type="add"]) => ({key, value, type}))}}]));
  const natural = result => (enchantOf(result)?.enchant.effects[0].ruleElements ?? []).find(rule => rule.data?.natural) ?? null;
  // The DMG's curly apostrophe; its creature types spared.
  const life = enchanted("Sword of Life Stealing", "sword-of-life-stealing", "When you attack a creature with this magic weapon and "
    + "roll a 20 on the d20 for the attack roll, that target takes an extra 15 Necrotic damage if it isn’t a Construct or an Undead, "
    + "and you gain Temporary Hit Points equal to the amount of Necrotic damage taken.", [["activities[attack].damage.critical.bonus", "15[necrotic]"]]);
  const drain = natural(life);
  assert.deepEqual([drain.id, drain.data], ["sword-of-life-stealing-natural-20", {domains: ["damage.weapon"],
    expression: {type: "constant", value: 15}, damageType: "necrotic", natural: 20}]);
  const bound = JSON.parse(JSON.stringify(drain.predicate).replaceAll("{{host}}", "sword"));
  const of = (targetType, tags=["weapon:sword"]) => ({tags, attack: {targetType}});
  // "attack a creature": not an object either.
  assert.deepEqual([of("humanoid"), of("construct"), of("undead"), of("humanoid", ["weapon:axe"]), of("object")]
    .map(context => evaluatePredicate(bound, context).ok), [true, false, false, false, false]);
  assert.equal(life.notes.some(note => note.startsWith("not automated")), false);
  assert.equal(life.notes.some(note => note.startsWith("drain:")), false, "its Temporary Hit Points are its hit rider (W4)");
  valid(actions(life)[0]);
  assert.deepEqual(actions(life)[0].system.definition.costs, {allOf: []}, "binding it is free (Q43), though dnd5e gives an Action");
  // The text's type over dnd5e's ("14d1[necrotic]" is 14), and no creature spared, only an object ("attack a creature").
  const sharp = natural(enchanted("Sword of Sharpness", "sword-of-sharpness", "When you attack a creature with this weapon and roll a 20 "
    + "on the d20 for the attack roll, that target takes an extra 14 Slashing damage and gains 1 Exhaustion level.",
  [["activities[attack].damage.critical.bonus", "14d1[necrotic]"]]));
  assert.deepEqual([sharp.data.expression.value, sharp.data.damageType, sharp.predicate], [14, "slashing", {all: [{tagsAny: ["weapon:{{host}}"]},
    {not: {oneOf: {path: "attack.targetType", values: ["object"]}}}]}]);
  // A 20 on any attack (not "attack a creature"): an object takes it too.
  const any = natural(enchanted("Test Blade", "test-blade", "When you roll a 20 on the attack roll with this weapon, the target takes an "
    + "extra 7 Slashing damage.", [["activities[attack].damage.critical.bonus", "7[slashing]"]]));
  assert.deepEqual(any.predicate, {tagsAny: ["weapon:{{host}}"]});
  // Vorpal Sword's 30 is for a creature it can't behead: noted, its +3 kept.
  const vorpal = enchanted("Vorpal Sword", "vorpal-sword", "When you attack a creature that has at least one head with this weapon and "
    + "roll a 20 on the d20 for the attack roll, you cut off one of the creature's heads. Such a creature instead takes an extra 30 "
    + "Slashing damage from the hit.", [["system.magicalBonus", 3, "upgrade"], ["activities[attack].damage.critical.bonus", 30]]);
  assert.equal(natural(vorpal), null);
  assert.equal(enchantOf(vorpal).enchant.effects[0].ruleElements.length, 2, "its +3");
  assert.equal(vorpal.notes.some(note => note.startsWith("damage: dnd5e's extra")), false, "its 30 is its offered option");

  // A weapon's own attacks: each Action its own amount, its id the weapon's.
  const weapon = (name, identifier, words, bonuses, types=["bludgeoning"], properties=[]) => convertItem(doc("weapon", name, identifier, {
    description: text(words), magicalBonus: 1, properties, type: {value: "martialM", baseItem: "mace"},
    damage: {base: {number: 1, denomination: 6, types}}, activities: Object.fromEntries(bonuses.map(([activityName, bonus], index) => [`a${index}`,
      activity("attack", {_id: `actattack${index}`, name: activityName, attack: {type: {value: "melee", classification: "weapon"}},
        damage: {includeBase: true, parts: [], critical: {bonus}}})]))}));
  const own = result => actions(result).map(item => [item.name, item.system.ruleElements.find(rule => rule.data?.natural) ?? null]);
  const mace = weapon("Mace of Smiting", "mace-of-smiting", "When you roll a 20 on an attack roll made with this weapon, the target takes an "
    + "extra 7 Bludgeoning damage, or 14 Bludgeoning damage if it’s a Construct.", [["", "7"], ["Attack Construct", "14"]]);
  assert.deepEqual(own(mace).map(([, rule]) => [rule.id, rule.data, rule.predicate]), [
    ["mace-of-smiting-natural-20", {domains: ["damage"], expression: {type: "constant", value: 7}, damageType: "bludgeoning", natural: 20}, undefined],
    ["mace-of-smiting-natural-20", {domains: ["damage"], expression: {type: "constant", value: 14}, damageType: "bludgeoning", natural: 20}, undefined]]);
  assert.equal(mace.notes.some(note => note.startsWith("Mace of Smiting")), false, "its destroying is its hit rider (W3)");
  // An untyped bonus takes the text's type; another weapon's rule is its own (its `extra:` tag).
  const axe = own(weapon("Axe of the Dwarvish Lords", "axe-of-the-dwarvish-lords", "When you attack a creature with the axe and roll a 20 "
    + "on the d20 for the attack roll, the axe deals an extra 20 Slashing damage.", [["Attack", "20"]], ["slashing"]))[0][1];
  assert.deepEqual([axe.id, axe.data.expression.value, axe.data.damageType], ["axe-of-the-dwarvish-lords-natural-20", 20, "slashing"]);
  // Not a 20 (any Critical Hit), an unknown type, or no text at all: noted once, however many copies its Action has.
  for ( const [words, bonus] of [["On a critical hit, the blade deals an extra 8d12 Force damage.", "8d12[force]"],
    ["When you roll a 20 on an attack roll made with this weapon, the target takes an extra 5 Sparkly damage.", "5"], ["", "5"]] ) {
    const result = weapon("Test Mace", "test-mace", words, [["", bonus]], ["bludgeoning"], ["ver"]);
    assert.deepEqual(own(result).map(([, rule]) => rule), [null, null], words);
    assert.equal(actions(result)[0].flags.wildpath.conversion.notes.filter(note => note === `damage: dnd5e's extra "${bonus}" on a Critical Hit is by hand`)
      .length, 1, words);
  }
});

test("Boon of Irresistible Offense's Overwhelming Strike: the higher of Strength and Dexterity on a 20, only the one it raised once recorded, of the attack's type (Q85)", () => {
  const boon = convertItem(doc("feat", "Boon of Irresistible Offense", "boon-of-irresistible-offense", {type: {value: "feat", subtype: "epicBoon"}}));
  const strike = boon.items.flatMap(item => item.system.ruleElements ?? []).find(rule => rule.id === "overwhelming-strike");
  assert.deepEqual(strike?.data, {domains: ["damage"], natural: 20, expression: {type: "max", onlyIncreased: true, terms: [{type: "ability-score", ability: "might"},
    {type: "ability-score", ability: "agility"}]}});
  assert.equal(boon.notes.some(note => note.startsWith("Overwhelming Strike")), false);
});

test("a use that only refills the uses its other activity spends is narrative (gathering up Ball Bearings)", () => {
  const bearings = spill => convertItem(doc("consumable", "Ball Bearings", "ball-bearings", {uses: {max: "1", recovery: []},
    description: {value: "<p>Each creature there must succeed on a DC 10 Dexterity saving throw or have the Prone condition.</p>"},
    activities: {a: activity("utility", {_id: "actrecover", name: "Recover Ball Bearings", consumption: {targets: [{type: "itemUses", value: "-1", target: ""}]}}),
      b: activity("save", {name: "Spill Ball Bearings", save: {ability: ["dex"], dc: {calculation: "", formula: "10"}},
        consumption: {targets: [{type: "itemUses", value: spill, target: ""}]}})}}));
  const gathered = bearings("1");
  const recover = actions(gathered).find(item => item.name.includes("Recover"));
  assert.deepEqual(recover.system.definition.restores.map(entry => entry.resourceId), ["ball-bearings"]);
  assert.equal(recover.flags.wildpath.conversion.notes[0], "not automated (utility, narrative): using it spends its cost; its description says the rest");
  assert.equal(realGapNotes(gathered.notes).some(note => note.startsWith("not automated (utility)")), false);
  // Uses nothing spends (a Staff of the Adder's snake head's Hit Points): the refill is not all there is, a real gap.
  assert.ok(realGapNotes(bearings("0").notes).some(note => note.startsWith("not automated (utility)")));
});

test("a passive save one of its effects asks with a Trigger is that effect's (Sanctuary's Save on Target)", () => {
  const sanctuary = ability => convertItem(doc("spell", "Sanctuary", "sanctuary", {level: 1, duration: {value: "1", units: "minute"},
    activities: {a: activity("utility", {name: "Cast", effects: [{_id: "wardedeffect0000"}]}),
      b: passive("save", {name: "Save on Target", activation: {type: "", override: true}, save: {ability, dc: {calculation: "spellcasting", formula: ""}}})}},
    [{_id: "wardedeffect0000", name: "Warded", type: "base", changes: [], statuses: [], transfer: false}]));
  const warded = sanctuary("wis");
  assert.ok(JSON.stringify(actions(warded)[0].system.definition.effects).includes("\"type\":\"Trigger\""), "the ward is its effect's Trigger");
  assert.equal(warded.notes.some(note => note.includes("Save on Target")), false);
  assert.ok(sanctuary("cha").notes.some(note => note.startsWith("\"Save on Target\" is passive or triggered")), "a save no Trigger asks stays noted");
});

test("Polymorph's passive transformation is its save's; an item casting it repeats the spell's notes for the census to count once", () => {
  const polymorph = {_id: "testPolymorph002", name: "Polymorph", type: "spell", img: "systems/dnd5e/icons/spell.webp", effects: [],
    system: {source: SRD, identifier: "polymorph", level: 4, preparation: {mode: "prepared"}, properties: ["vocal", "concentration"],
      activation: {type: "action"}, range: {value: "60", units: "ft"}, target: {affects: {type: "creature", count: 1}, template: {}},
      duration: {value: "1", units: "hour"}, activities: {a: activity("save", {save: {ability: ["wis"], dc: {calculation: "spellcasting", formula: ""}}}),
        b: passive("transform", {_id: "acttransform", activation: {type: "", override: true}})}}};
  const beasts = [{uuid: "Compendium.wildpath.srd-creatures.Actor.bear", name: "Brown Bear", cr: 1}];
  const spell = convertItem(polymorph, {beasts});
  assert.deepEqual(spell.notes, ["transform: a Beast the caster chooses; what the creature may do in its form is by hand"]);
  assert.deepEqual(realGapNotes(spell.notes), [], "its form's anatomy is the GM's call");
  assert.ok(convertItem(polymorph).notes.some(note => note.startsWith("\"transform\" is passive or triggered")), "no Beasts: nothing carries it");

  const hat = convertItem({_id: "testHatOfSpells1", name: "Hat of Spells", type: "equipment", img: "icons/svg/item-bag.svg", effects: [],
    system: {source: SRD, identifier: "hat-of-spells", description: {value: "<p>Make a DC 10 Intelligence (Arcana) check.</p>"},
      activities: {a: activity("cast", {spell: {uuid: "Compendium.x.testPolymorph002"}}), b: passive("check", {name: "Unknown Spell Check"})}}},
  {beasts, spells: {testPolymorph002: polymorph}});
  assert.ok(hat.notes.includes(spell.notes[0]), "its own notes still show the spell's");
  assert.deepEqual(hat.castNotes, spell.notes);
  assert.deepEqual(censusNotes(hat), ["\"Unknown Spell Check\" is passive or triggered: not automated"], "the census counts its own only");
});

test("a summon's second roll its creature does to those near it is the area its creature carries (summon.area), not a second cast", () => {
  const creatures = {orb: "Compendium.wildpath.srd-creatures.Actor.orb"};
  const summoning = (identifier, text, roll, {match={saves: true}, level=2}={}) => convertItem(doc("spell", identifier, identifier, {level,
    preparation: {mode: "prepared"}, properties: ["concentration"], duration: {value: "1", units: "minute"}, range: {value: "60", units: "ft"},
    description: {value: `<p>${text}</p>`}, activities: {a: activity("summon", {profiles: [{count: "", uuid: "Compendium.dnd5e.actors24.Actor.orb"}],
      match}), b: activity("save", {_id: "actsave", sort: 1, ...roll})}}), {creatures});
  const fire = {save: {ability: ["dex"], dc: {calculation: "spellcasting"}}, damage: {onSave: "half", parts: [{number: 2, denomination: 6,
    types: ["fire"], scaling: {mode: "whole", number: 1}}]}};
  const orb = summoning("test-orb", "A test orb appears. Any creature that ends its turn within 5 feet of the orb makes a Dexterity saving "
    + "throw, taking 2d6 Fire damage on a failed save or half as much damage on a successful one. The orb sheds Bright Light in a 20-foot "
    + "radius and Dim Light for an additional 20 feet. The damage increases by 1d6 for each spell slot level above 2.", fire);
  assert.deepEqual(actions(orb).map(item => [item._id, item.name]), [["testorb000000000", "test-orb"]], "one Action, its own id, no second cast");
  const definition = actions(orb)[0].system.definition;
  valid(actions(orb)[0]);
  const {area, match} = definition.summon;
  assert.deepEqual(match, {saves: true});
  assert.deepEqual([area.shape, area.size, area.persistence.light, area.persistence.affects, area.persistence.budget],
    ["emanation", {value: 5, unit: "ft"}, {bright: 20, dim: 40}, undefined, undefined]);
  const [trigger] = area.persistence.triggers;
  assert.deepEqual(trigger.on, ["turn.ended"]);
  assert.equal(trigger.action.save.ability, "agility");
  assert.ok(trigger.action.tags.includes("spell:test-orb"), "its spell, for what is immune to it");
  assert.deepEqual(trigger.action.damage[0].saveOutcomePolicy, {success: "half", failure: "full"});
  assert.deepEqual(definition.configuration.find(choice => choice.id === "spell-slot").effects.map(effect => [effect.type, effect.componentIds]),
    [["scaleDamage", ["damage-1"]]], "the slot's dice reach the carried damage");
  assert.deepEqual(orb.notes, []);

  // "Any enemy that moves to a space within 10 feet ... or starts its turn there"; "vanishes when it has dealt a total of 60 damage".
  const warden = summoning("test-warden", "A test warden appears. Any enemy that moves to a space within 10 feet of the warden for the first "
    + "time on a turn or starts its turn there makes a Dexterity saving throw, taking 20 Radiant damage on a failed save or half as much damage "
    + "on a successful one. The warden vanishes when it has dealt a total of 60 damage.", {save: {ability: ["dex"], dc: {calculation: "spellcasting"}},
    damage: {onSave: "half", parts: [{custom: {enabled: true, formula: "20"}, types: ["radiant"]}]}}, {level: 4});
  const kept = actions(warden)[0].system.definition.summon.area;
  assert.deepEqual([kept.size.value, kept.persistence.affects, kept.persistence.budget], [10, "enemies", {damage: 60}]);
  // No "only once per turn": entering "for the first time on a turn" is once a turn on its own record, as a placed area's
  // (lastingArea, Web), so one hit as its turn starts saves again when it steps out and back in.
  assert.deepEqual([kept.persistence.oncePerTurn, kept.persistence.triggers.map(({on, once}) => [on, once])],
    [false, [[["turn.started"], undefined], [["area.entered"], "turn"]]]);

  // "you can force that creature": its caster's enemies, asked directly; "a creature you can see": only those its caster sees
  // (its trigger's targeting.eligible, Q30); no "half as much" in it or the next sentence: none on a success.
  const pack = summoning("test-pack", "A test pack appears. Whenever a creature you can see enters a space within 10 feet of the pack or ends "
    + "its turn there, you can force that creature to make a Dexterity saving throw. On a failed save, the creature takes 3d10 Slashing damage. "
    + "A creature makes this save only once per turn.",
  {save: {ability: ["dex"], dc: {calculation: "spellcasting"}}, damage: {onSave: "half", parts: [{number: 3, denomination: 10, types: ["slashing"]}]}},
  {level: 3});
  const packed = actions(pack)[0].system.definition.summon.area;
  assert.deepEqual([packed.persistence.affects, packed.persistence.triggers[0].action.targeting], ["enemies",
    {type: "single", eligible: {equals: {path: "seenBySource", value: true}}}]);
  assert.equal(validateActionDefinition(actions(pack)[0].system.definition).ok, true);
  assert.deepEqual([packed.persistence.oncePerTurn, packed.persistence.triggers.map(({on}) => on)], [undefined, [["turn.ended", "area.entered"]]],
    "\"only once per turn\": one trigger on the area's shared record");
  assert.deepEqual(packed.persistence.triggers[0].action.damage[0].saveOutcomePolicy, {success: "none", failure: "full"});
  assert.deepEqual(pack.notes, [], "nothing of whom it reaches is by hand");
  assert.equal(kept.persistence.triggers[0].action.targeting, undefined, "no \"you can see\": every creature in reach");

  // Without that wording the save stays an Action of its own, and a summon without match.saves keeps its creature's DCs.
  const plain = summoning("test-plain", "A test spirit appears. You can make it attack.", fire, {match: {attacks: true}});
  assert.deepEqual(actions(plain).map(item => item.name), ["test-plain (summon)", "test-plain (save)"]);
  assert.equal(actions(plain)[0].system.definition.summon.area, undefined);
  assert.deepEqual(actions(plain)[0].system.definition.summon.match, {attacks: true});
});

test("a spell-made creature: its feature its spell's area carries is its spell's; its own Bonus Action is its own (Q32)", () => {
  const text = "A test warden appears. Any enemy that moves to a space within 10 feet of the warden for the first time on a turn or starts "
    + "its turn there makes a Dexterity saving throw, taking 20 Radiant damage on a failed save or half as much damage on a successful one. "
    + "The warden vanishes when it has dealt a total of 60 damage. As a Bonus Action on your later turns, you can move the warden.";
  const roll = {save: {ability: ["dex"], dc: {calculation: "spellcasting"}}, damage: {onSave: "half", parts: [{custom: {enabled: true,
    formula: "20"}, types: ["radiant"]}]}};
  const spell = doc("spell", "Test Warden", "test-warden", {level: 4, description: {value: `<p>${text}</p>`}, activities: {
    a: activity("summon", {profiles: []}), b: activity("save", {_id: "actsave", sort: 1, ...roll})}});
  spell._id = "testWardenSpell0";
  const guarded = {...doc("feat", "Guarded Area", "guarded-area", {description: {value: `<p>${text}</p>`}, uses: {max: "60", spent: 0},
    activities: {a: passive("save", roll), b: passive("utility", {_id: "actpool", name: "Consume Damage Pool",
      consumption: {targets: [{type: "itemUses", value: "5"}]}})}}), _id: "guardedArea00001"};
  const strike = {...doc("feat", "Strike", "strike", {description: {value: "<p>It strikes.</p>"}, activities: {
    a: activity("attack", {activation: {type: "bonus"}, attack: {type: {value: "melee"}}})}}), _id: "wardenStrike0001"};
  const warden = (biography, items) => convertActor({_id: "testwarden000001", name: "Test Warden", type: "npc", items, system: {source: SRD,
    details: {cr: 0, biography: {value: biography}}, abilities: {}, attributes: {hp: {max: 1}, movement: {walk: "0"}, ac: {flat: 10}},
    traits: {size: "lg"}}}, {spells: {[spell._id]: spell}});
  const made = warden(`<p>@Embed[Compendium.dnd5e.spells24.Item.${spell._id} caption=false]</p>`, [guarded, strike]);
  const feature = made.actor.items.find(item => item.name === "Guarded Area");
  assert.deepEqual([feature.system.ruleElements, feature.flags.wildpath.conversion.notes], [[], []],
    "its save and its damage pool are the spell's area and budget");
  // It acts on its own turn at its own Initiative with its own Bonus Action (Q32): nothing by hand.
  assert.equal(made.notes.some(note => note.includes("summoner's")), false);
  assert.equal(made.notes.some(note => note.startsWith("Guarded Area")), false);
  const own = warden("<p>A warden of its own.</p>", [guarded, strike]);
  assert.ok(own.notes.some(note => note.includes("is passive or triggered")), "not made by the spell: its own, by hand as before");
  assert.equal(own.notes.some(note => note.includes("summoner's")), false);
});

test("a sphere's caster-paid Roll moves and rams, its spell's area answering the ram; a pack's free Move waits for its caster (Q33)", () => {
  const save = {save: {ability: ["dex"], dc: {calculation: "spellcasting"}}, damage: {onSave: "half", parts: [{number: 2, denomination: 6,
    types: ["fire"]}]}};
  const ram = "If you move the sphere into a creature's space, that creature makes the save against the sphere, and the sphere stops moving "
    + "for the turn.";
  const spellText = "A test sphere appears. Any creature that ends its turn within 5 feet of the sphere makes a Dexterity saving throw, taking "
    + `2d6 Fire damage on a failed save or half as much damage on a successful one. As a Bonus Action, you can move the sphere up to 30 feet. ${ram}`;
  const spell = doc("spell", "Test Sphere", "test-sphere", {level: 2, preparation: {mode: "prepared"}, properties: ["concentration"],
    duration: {value: "1", units: "minute"}, range: {value: "60", units: "ft"}, description: {value: `<p>${spellText}</p>`}, activities: {
      a: activity("summon", {profiles: [{count: "", uuid: "Compendium.dnd5e.actors24.Actor.orb"}], match: {saves: true}}),
      b: activity("save", {_id: "actsave", sort: 1, ...save})}});
  spell._id = "testSphereSpell0";
  const triggers = actions(convertItem(spell, {creatures: {orb: "Compendium.wildpath.srd-creatures.Actor.orb"}}))[0].system.definition
    .summon.area.persistence.triggers;
  assert.deepEqual(triggers.map(({on}) => on), [["turn.ended"], ["area.rammed"]], "a creature it is rolled into saves too, as written");
  assert.deepEqual(triggers[1].action, triggers[0].action, "the same save, at its caster's DC and its slot's dice");

  const made = (id, items, madeBy) => convertActor({_id: id, name: "Test Summon", type: "npc", items, system: {source: SRD,
    details: {cr: 0, biography: {value: `<p>@Embed[Compendium.dnd5e.spells24.Item.${madeBy._id} caption=false]</p>`}}, abilities: {},
    attributes: {hp: {max: 1}, movement: {walk: "30"}, ac: {flat: 10}}, traits: {size: "sm"}}}, {spells: {[madeBy._id]: madeBy}});
  const roll = doc("feat", "Roll", "roll", {description: {value: `<p>As a Bonus Action, you can move the sphere up to 30 feet, rolling it `
    + `along the ground. ${ram}</p>`}, activities: {a: activity("save", {activation: {type: "bonus", condition: "Bonus Action used by summoner"},
    target: {affects: {count: "1", type: "creature"}}, save: {ability: ["dex"], dc: {calculation: "", formula: "5"}}, damage: {parts: []}})}});
  const sphere = made("testsphere000001", [roll], spell);
  const rolled = sphere.actor.items.find(item => item.name === "Roll");
  valid(rolled);
  const definition = rolled.system.definition;
  assert.deepEqual([definition.save, definition.targeting, definition.controllerCosts], [undefined, {type: "self"},
    {allOf: [{capability: "bonus-action", amount: 1}]}], "no DC 5 save of its own: the ram's save is its spell's area");
  assert.deepEqual(definition.effects[0].ruleElements.map(rule => rule.data.domains), [["resources.movement.max"], ["occupancy.ram"]]);
  assert.deepEqual([definition.effects[0].ruleElements[0].data.value, definition.effects[0].duration], [30,
    {value: 0, units: "turns", expiry: "turnEnd"}]);
  assert.deepEqual(rolled.flags.wildpath.conversion.notes, [], "nothing by hand");
  assert.equal(sphere.actor.system.resources.movement.base, 0, "it moves only when its caster rolls it (Q99 (c))");

  const packText = "A test pack appears. You have Advantage on Strength saving throws while you're within 5 feet of the pack, and when you "
    + "move on your turn, you can also move the pack up to 30 feet to an unoccupied space you can see.";
  const packSpell = {...doc("spell", "Test Pack", "test-pack", {level: 3, description: {value: `<p>${packText}</p>`}, activities: {}}),
    _id: "testPackSpell000"};
  const pack = made("testpack00000001", [], packSpell);
  const move = pack.actor.items.find(item => item.name === "Move");
  valid(move);
  const free = move.system.definition;
  assert.deepEqual([free.byController, free.costs, free.controllerCosts, free.targeting], [true, {allOf: []}, undefined, {type: "self"}],
    "free, and its caster's to take (on its caster's bar)");
  assert.deepEqual(free.effects[0].ruleElements.map(rule => [rule.data.domains[0], rule.data.value]), [["resources.movement.max", 30]]);
  assert.equal(pack.actor.system.resources.movement.base, 0, "the pack moves only with its caster");
  const marker = `${free.id}:effect-1`;
  const usable = ({ownTurn=true, spent=10, conditions=[]}={}) => evaluatePredicate(free.requires, {conditions,
    controller: {ownTurn, actorSystem: {resources: {movement: {spent}}}}}).ok;
  assert.deepEqual([usable(), usable({spent: 0}), usable({ownTurn: false}), usable({conditions: [marker]})], [true, false, false, false],
    "once its caster has moved on its own turn, once a turn (its own marker)");
  const plain = made("testplain0000001", [], {...packSpell, _id: "testPlainSpell00", system: {...packSpell.system,
    description: {value: "<p>A test pack appears.</p>"}}});
  assert.deepEqual([plain.actor.items.some(item => item.name === "Move"), plain.actor.system.resources.movement.base], [false, 30]);
});

test("a controlled mount keeps its rider's turn, and a commanded summon's caster-side Bonus Action use is its own Command (Q32, Q99)", () => {
  const creatures = {spirit: "Compendium.wildpath.srd-creatures.Actor.spirit"};
  const summoning = (identifier, text, extra={}) => convertItem(doc("spell", identifier, identifier, {level: 2,
    preparation: {mode: "prepared"}, duration: {value: "1", units: "hour"}, range: {value: "30", units: "ft"},
    description: {value: `<p>${text}</p>`}, activities: {a: activity("summon", {profiles: [{count: "",
      uuid: "Compendium.dnd5e.actors24.Actor.spirit"}]}), ...extra}}), {creatures});
  const steed = summoning("test-steed", "In combat, it shares your Initiative count, and it functions as a controlled mount while you ride it.");
  // 2024's and 2014's Phantom Steed: damage ends the spell, and the steed fades for a minute.
  for ( const ends of ["The spell ends early if the steed takes any damage.", "The spell ends if you use an action to dismiss it or if the steed takes any damage."] ) {
    const phantom = summoning("test-phantom", `When the spell ends, the steed gradually fades, giving the rider 1 minute to dismount. ${ends}`);
    const {endsWhen, fades} = actions(phantom)[0].system.definition.summon;
    valid(actions(phantom)[0]);
    assert.deepEqual([endsWhen, fades], ["damaged", 10]);
  }
  assert.equal(actions(steed)[0].system.definition.summon.initiative, "summoner");
  valid(actions(steed)[0]);
  const plain = summoning("test-spirit", "In combat, it shares your Initiative count and takes its turn immediately after yours.");
  assert.equal(actions(plain)[0].system.definition.summon.initiative, undefined, "it rolls its own when it acts");
  const fey = summoning("test-fey", "As a Bonus Action on your later turns, you can teleport the spirit and make the attack.", {
    b: activity("utility", {_id: "actteleport", sort: 1, name: "Teleport and Attack", activation: {type: "bonus", override: false}})});
  assert.deepEqual(actions(fey).map(item => item.name), ["test-fey"], "its spirit's own Command, not a caster-side Bonus Action");
  const hound = summoning("test-hound", "On your later turns, you can take a Magic action to move the hound up to 30 feet.", {
    b: activity("utility", {_id: "actmove", sort: 1, name: "Move Hound"})});
  assert.deepEqual(actions(hound).map(item => item.name), ["test-hound (summon)", "test-hound (Move Hound)"], "an Action of its caster's stays");
});

// Synthetic wording in this project's own words, shaped as the PHB's Primal Companion row (gap cluster fw-companion).
const COMMAND_TEXT = "In combat, the wolf acts during your turn. It moves and reacts on its own, but the only action it takes is the Dodge"
  + " action unless you take a Bonus Action to command it to take another action.";

test("a summon commanded with its summoner's Bonus Action: its Actions cost that Bonus Action, its Command is no Action, it rolls its own Initiative", () => {
  const companion = (text, extra={}) => convertItem(doc("feat", "Test Companion", "test-companion", {description: {value: `<p>${text}</p>`},
    activities: {a: activity("summon", {profiles: [{count: "", uuid: "Compendium.dnd5e.actors24.Actor.wolf"}]}), ...extra}}),
  {creatures: {wolf: "Compendium.wildpath.srd-creatures.Actor.wolf"}});
  const summonOf = text => actions(companion(text))[0].system.definition.summon;
  const BONUS = {allOf: [{capability: "bonus-action", amount: 1}]};
  assertReads(text => summonOf(text).controllerCosts, {reads: [
    {name: "a Bonus Action command", text: COMMAND_TEXT, expected: BONUS},
    {name: "on its turn, used, a comma", text: "The only action it takes on its turn is the Dodge action, unless you use a bonus action on your"
      + " turn to command it.", expected: BONUS}
  ], misses: [
    {name: "an action its summoner takes", text: COMMAND_TEXT.replace("a Bonus Action", "a Magic action")},
    {name: "acting freely", text: "The wolf obeys your commands and takes its own turn."}
  ]});
  const commanded = companion(COMMAND_TEXT, {b: activity("utility", {_id: "actcommand", sort: 1, name: "Command",
    activation: {type: "bonus", override: false}})});
  assert.deepEqual(actions(commanded).map(item => item.name), ["Test Companion"], "the Command is the commanded Action's own cost");
  const {summon} = actions(commanded)[0].system.definition;
  assert.equal(summon.initiative, "own", "it rolls its own Initiative (Q32's scope), though its summoner pays for its commanded Actions");
  valid(actions(commanded)[0]);
  assert.ok(commanded.notes.some(note => note.startsWith("summon: its common actions (Dash, Help) need no command")));
  const free = companion("The wolf obeys your commands.", {b: activity("utility", {_id: "actcommand", sort: 1, name: "Command",
    activation: {type: "bonus", override: false}})});
  assert.equal(actions(free).length, 2, "without the wording its Bonus Action use stays");
  assert.equal(actions(free)[0].system.definition.summon.initiative, undefined);
});

test("match.saves: a class feature's summon matches its summoner's save DC too (Investment of the Chain Master)", () => {
  const feat = convertItem(doc("feat", "Test Chain", "test-chain", {activities: {a: activity("summon", {profiles: [{count: "",
    uuid: "Compendium.dnd5e.actors24.Actor.orb"}], match: {attacks: true, saves: true}})}}),
  {creatures: {orb: "Compendium.wildpath.srd-creatures.Actor.orb"}});
  assert.deepEqual(actions(feat)[0].system.definition.summon.match, {attacks: true, saves: true});
});
const RUST = "The object takes a -1 penalty to the AC it offers (armor) or to its attack rolls (weapon). Armor is destroyed if the "
  + "penalty reduces its AC to 10, and a weapon is destroyed if its penalty reaches -5.";
const OOZE = "Nonmagical armor worn by the target takes a −1 penalty to the AC it offers. The armor is destroyed if the penalty "
  + "reduces its AC to 10.";

test("wearOf: what a text wears down on its target, and the limit each is gone at", () => {
  assertReads(wearOf, {reads: [
    {name: "Rust Monster's Antennae", text: RUST, expected: {armor: 10, weapon: 5}},
    {name: "Gray Ooze's Pseudopod", text: OOZE, expected: {armor: 10}},
    {name: "a weapon alone, an en dash", text: "A weapon is destroyed if its penalty reaches –3.", expected: {weapon: 3}}
  ], misses: [
    {name: "Corrosive Form: the weapon that hit it", text: "Any nonmagical weapon takes a cumulative −1 penalty to attack rolls immediately "
      + "after dealing damage to the gray ooze. The weapon is destroyed if the penalty reaches −5."},
    {name: "a penalty with no limit", text: "The armor takes a -1 penalty to the AC it offers."},
    {name: "empty", text: ""}
  ]});
});

test("a save or attack that wears down its target's gear gets a wear item row, on a failed save or a hit, and no note", () => {
  const antennae = convertItem(doc("feat", "Antennae", "antennae", {description: {value: `<p>${RUST}</p>`},
    activities: {a: activity("save", {save: {ability: "dex", dc: {formula: "11"}}, damage: {parts: []}})}}));
  valid(actions(antennae)[0]);
  assert.deepEqual(actions(antennae)[0].system.definition.effects, [{id: "effect-1", type: "item", item: "held", outcome: "wear",
    wear: {armor: 10, weapon: 5}, saveOutcomePolicy: "failure"}]);
  assert.deepEqual(antennae.notes, ["wear: which object it picks (worn armor is taken first, then a held weapon; one only carried is not) is by hand"],
    "no longer rolled with the rest by hand; only the pick it does not make");
  const metal = convertItem(doc("feat", "Antennae", "antennae", {description: {value: `<p>It targets one nonmagical metal object.</p><p>${RUST}</p>`},
    activities: {a: activity("save", {save: {ability: "dex", dc: {formula: "11"}}, damage: {parts: []}})}}));
  assert.deepEqual(metal.notes, ["wear: its object being metal, and which object it picks (worn armor is taken first, then a held weapon; "
    + "one only carried is not) are by hand"]);
  const pseudopod = convertItem(doc("feat", "Pseudopod", "pseudopod", {description: {value: `<p>${OOZE}</p>`},
    activities: {a: activity("attack", {attack: {type: {value: "melee", classification: "natural"}},
      damage: {parts: [{number: 2, denomination: 8, types: ["acid"]}]}})}}));
  valid(actions(pseudopod)[0]);
  assert.deepEqual(actions(pseudopod)[0].system.definition.effects, [{id: "effect-1", type: "item", item: "held", outcome: "wear",
    wear: {armor: 10}}], "an attack's rows land on a hit");
  // dnd5e's own lasting -1 AC beside it (a Black Pudding's) would count twice; another effect stays.
  const change = (_id, name, key, value) => ({_id, name, system: {changes: [{key, value, type: "add"}]}});
  const both = convertItem(doc("feat", "Pseudopod", "pseudopod", {description: {value: `<p>${OOZE}</p>`},
    activities: {a: activity("attack", {attack: {type: {value: "melee", classification: "natural"}}, effects: [{_id: "damaged000000001"}, {_id: "slowed0000000001"}],
      damage: {parts: [{number: 2, denomination: 8, types: ["acid"]}]}})}},
  [change("damaged000000001", "Damaged: -1 AC", "system.attributes.ac.bonus", "-1"), change("slowed0000000001", "Slowed", "system.attributes.movement.walk", "-10")]));
  assert.deepEqual(actions(both)[0].system.definition.effects.map(effect => effect.wear ?? effect.name), ["Slowed", {armor: 10}]);
  const plain = convertItem(doc("feat", "Antennae", "antennae", {description: {value: "<p>The object is touched.</p>"},
    activities: {a: activity("save", {save: {ability: "dex", dc: {formula: "11"}}, damage: {parts: []}})}}));
  assert.equal(actions(plain)[0].system.definition.effects, undefined, "no wording, no row");
});

test("a poison that coats one weapon (Basic Poison) deals its damage on the next hit, not to its user", () => {
  const vial = text => convertItem(doc("consumable", "Test Venom", "test-venom", {type: {value: "potion"}, uses: {max: "1", recovery: []},
    description: {value: text}, activities: {a: activity("damage", {activation: {type: "bonus"}, range: {units: "self"},
      consumption: {targets: [{type: "itemUses", value: "1"}]}, damage: {parts: [{number: 1, denomination: 4, types: ["poison"]}]}})}}));
  const [use] = actions(vial("<p>You can use a vial of this poison to coat one weapon.</p>"));
  valid(use);
  const {costs, damage, save, effects: [coat]} = use.system.definition;
  assert.deepEqual([costs.allOf, damage, save, coat.endsWhen, coat.duration], [[{capability: "bonus-action", amount: 1}, {capability: "test-venom", amount: 1}],
    undefined, undefined, "hits", {value: 1, units: "minutes"}]);
  const {event, action} = coat.ruleElements[0].data;
  assert.deepEqual([event, action.costs, action.targeting.type, action.save, action.damage[0].damageType, action.damage[0].expression],
    ["attack.hit", {allOf: []}, "single", undefined, "poison", {type: "dice", number: 1, faces: 4}]);
  const [oil] = actions(vial("<p>One vial of this oil can coat one weapon.</p>"));
  assert.deepEqual([oil.system.definition.effects, oil.system.definition.damage.length], [undefined, 1], "no poison, no coat");
});

test("a poison's counted repeat (Burnt Othur Fumes): a marker its failure gives repeats the save, its passive damage folded in", () => {
  const passive = {type: "", override: false, condition: ""};
  const text = "<p>A creature subjected to Burnt Othur Fumes must succeed on a DC 13 Constitution saving throw or take 10 (3d6) Poison damage,"
    + " and it must repeat the save at the start of each of its turns. On each successive failed save, the creature takes 3 (1d6) Poison"
    + " damage. After three successful saves, the poison ends.</p>";
  const fumes = (description, second={}) => convertItem(doc("consumable", "Burnt Othur Fumes", "burnt-othur-fumes", {description: {value: description},
    activities: {a: activity("save", {name: "Use Poison", save: {ability: "con", dc: {formula: "13"}},
      damage: {onSave: "none", parts: [{number: 3, denomination: 6, bonus: "", types: ["poison"]}]}}),
    b: activity("damage", {_id: "actsuccessive", name: "Successive Failed Save Damage", activation: passive,
      damage: {parts: [{number: 1, denomination: 6, bonus: "", types: ["poison"], ...second}]}})}}));
  const converted = fumes(text);
  const [used] = actions(converted);
  assert.equal(validateActionDefinition(used.system.definition).ok, true);
  assert.deepEqual(used.system.definition.effects, [{id: "effect-1", type: "effect", name: "Burnt Othur Fumes", ruleElements: [],
    saveOutcomePolicy: "failure", repeatSave: "turnStart", repeatDamage: [{id: "repeat-damage-1", expression: {type: "dice", number: 1, faces: 6},
      damageType: "poison"}], metadata: {repeatSave: {successes: 3}}}]);
  assert.deepEqual(converted.notes.filter(note => note.includes("Successive")), [], "its passive damage is the repeat's");
  // A passive damage of other dice is still its own, noted; text with no counted repeat gives no marker.
  assert.equal(fumes(text, {denomination: 8}).notes.some(note => note.includes("Successive")), true);
  const plain = fumes("<p>A creature subjected to it must succeed on a DC 13 Constitution saving throw or take 10 (3d6) Poison damage.</p>");
  assert.equal(actions(plain)[0].system.definition.effects, undefined);
});

test("a made-from weapon's once-a-dawn reroll and a gear's set natural are test offers (Luck Blade's Luck, Clockwork Amulet)", () => {
  // Luck Blade's Luck rides its binding: a reroll of a failed D20 Test from its activity's own pool (not the Wish's charges),
  // never while Incapacitated, offered only while the binding gives its benefits; its "1d20" is the reroll, not a bonus.
  const bonus = [["name", "Luck Blade ({})"], ["system.magicalBonus", 1, "upgrade"], ["system.attunement", "required"]];
  const luck = passive("utility", {_id: "actluck", name: "Luck", roll: {formula: "1d20"}, consumption: {targets: [{type: "activityUses", value: "1"}]},
    uses: {spent: 0, max: "1", recovery: [{period: "dawn", type: "recoverAll"}]}});
  const wish = activity("utility", {_id: "actwish", name: "Wish", consumption: {targets: [{type: "itemUses", value: "1"}]}});
  const bladeDoc = madeFrom({name: "Luck Blade", identifier: "luck-blade", effects: [{_id: "bladeenchant0000", changes: bonus}], others: {a: luck, b: wish}});
  bladeDoc.system.uses = {spent: 0, max: "3", recovery: []};
  const blade = convertItem(bladeDoc);
  const offering = blade.items.find(item => item.flags.wildpath.testOffer);
  assert.deepEqual(offering?.flags.wildpath.testOffer, {tests: ["check", "save", "attack"], reroll: true,
    unlessStatus: ["incapacitated", "stunned", "paralyzed", "petrified", "unconscious"], pool: "luck-blade-luck",
    requires: {equals: {path: "enchantments.luck-blade", value: true}}});
  assert.deepEqual(offering.system.ruleElements.map(rule => [rule.data.resourceId, rule.data.maximum.value, rule.data.recovery]),
    [["luck-blade-luck", 1, "longRest"]], "its own pool, once per dawn");
  assert.equal(blade.notes.some(note => note.includes("\"Luck\"")), false, "no longer by hand");
  // Its Wish, now its binding's, keeps the blade's charges it spends.
  const carried = enchantOf(blade).enchant.effects[0].grantedActions[0];
  assert.ok(carried.system.definition.costs.allOf.some(cost => cost.capability === "luck-blade"));
  assert.deepEqual(carried.system.ruleElements.find(rule => rule.data.resourceId === "luck-blade")?.data.maximum, {type: "constant", value: 3});
  assert.equal(evaluatePredicate(offering.flags.wildpath.testOffer.requires, {enchantments: {"luck-blade": true}}).ok, true);
  assert.equal(evaluatePredicate(offering.flags.wildpath.testOffer.requires, {enchantments: {}}).ok, false, "not without its binding");
  // Another made-from weapon's Luck is not read.
  const other = convertItem(madeFrom({effects: [{_id: "bladeenchant0000", changes: bonus}], others: {a: luck}}));
  assert.equal(other.items.some(item => item.flags.wildpath.testOffer), false);
  assert.ok(other.notes.includes("\"Luck\" is passive or triggered: not automated"));

  // Clockwork Amulet: an attack roll's d20 becomes a 10, from the amulet's own once-a-dawn use, as a feature it brings.
  const amuletOf = uses => convertItem(doc("equipment", "Clockwork Amulet", "clockwork-amulet", {type: {value: "trinket"}, uses,
    activities: {a: passive("utility", {_id: "actforgo", name: "Forgo Roll", roll: {formula: "10"},
      consumption: {targets: [{type: "itemUses", value: "1"}]}})}}));
  const amulet = amuletOf({spent: 0, max: "1", recovery: [{period: "dawn", type: "recoverAll"}]});
  const offer = amulet.items.find(item => item.flags.wildpath.testOffer);
  assert.deepEqual([offer?.type, offer?.flags.wildpath.testOffer], ["feature", {tests: ["attack"], setNatural: 10, pool: "clockwork-amulet"}]);
  assert.equal(amulet.notes.some(note => note.includes("Forgo Roll")), false);
  // With no use to spend it is not offered for free: its text stays by hand.
  const unlimited = amuletOf({spent: 0, max: "", recovery: []});
  assert.equal(unlimited.items.some(item => item.flags.wildpath.testOffer), false);
  assert.ok(unlimited.notes.some(note => note.startsWith("\"Forgo Roll\" is passive or triggered")));
});

// Session audit: what a save deals and gives on its own text where dnd5e's data disagrees, and two targets dnd5e leaves wide.
test("a save's success follows its text: \"Success: Half damage\" halves, \"succeed ... or take\" with no half deals none", () => {
  const saving = (text, onSave) => actions(convertItem(doc("feat", "Test Engulf", "test-engulf", {description: {value: `<p>${text}</p>`},
    activities: {a: activity("save", {save: {ability: "dex", dc: {formula: "12"}}, damage: {onSave, parts: [{number: 3, denomination: 6, types: ["acid"]}]}})}})))[0]
    .system.definition.damage[0].saveOutcomePolicy;
  assert.deepEqual(saving("Dexterity Saving Throw: DC 12. Failure: 10 (3d6) Acid damage. Success: Half damage.", "none"), {success: "half", failure: "full"});
  assert.deepEqual(saving("A creature must succeed on a DC 16 Constitution saving throw or take 3 (1d6) Poison damage.", "half"), {success: "none", failure: "full"});
  assert.deepEqual(saving("Each creature makes a DC 12 Dexterity saving throw, taking 3d6 Acid damage on a failed save or half as much on a success.", "half"),
    {success: "half", failure: "full"}, "its text halves");
  assert.deepEqual(saving("A creature must succeed on a DC 16 Constitution saving throw or take 3 (1d6) Poison damage. A second saving throw ends it.", "half"),
    {success: "none", failure: "full"}, "a later save changes nothing (Contagion)");
  assert.deepEqual(saving("A creature must succeed on a DC 16 Constitution saving throw or take 3 (1d6) Poison damage. A second saving throw halves it.", "half"),
    {success: "half", failure: "full"}, "either of two saves may halve: dnd5e's word stands");
});

test("a \"Success: Half damage\" that goes on is halved with a by-hand note for the rest; alone, or a push on a success, it has none", () => {
  const SUCCESS_MORE = "save: what a success does besides halving its damage is by hand";
  const engulf = text => convertItem(doc("feat", "Test Engulf", "test-engulf", {description: {value: `<p>${text}</p>`},
    activities: {a: activity("save", {save: {ability: "dex", dc: {formula: "12"}}, damage: {onSave: "none", parts: [{number: 3, denomination: 6, types: ["acid"]}]}})}}));
  const more = engulf("Dexterity Saving Throw: DC 12. Failure: 10 (3d6) Acid damage. Success: Half damage, and the target moves to an unoccupied space within 5 feet.");
  assert.deepEqual(actions(more)[0].system.definition.damage[0].saveOutcomePolicy, {success: "half", failure: "full"});
  assert.ok(more.notes.includes(SUCCESS_MORE));
  assert.ok(!engulf("Dexterity Saving Throw: DC 12. Failure: 10 (3d6) Acid damage. Success: Half damage.").notes.includes(SUCCESS_MORE), "nothing more");
  assert.ok(!engulf("Dexterity Saving Throw: DC 12. Failure: 10 (3d6) Acid damage. Success: Half damage, and the target is pushed 5 feet straight away from it.")
    .notes.includes(SUCCESS_MORE), "the push is automated");
  // The SRD Gelatinous Cube's Engulf keeps the note.
  const cube = packed("srd-creatures", "gelatinous-cube-mmGelatinousCube");
  const save = cube.items.find(item => item.name === "Engulf (Save)");
  assert.deepEqual(save.system.definition.damage[0].saveOutcomePolicy, {success: "half", failure: "full"});
  assert.deepEqual(save.flags.wildpath.conversion.notes, [SUCCESS_MORE]);
});

test("an engulfed target's damage on its holder's turns is the holder's Trigger on each creature it restrains; with no hold row it stays by hand", () => {
  const text = "<p>Failure: 10 (3d6) Acid damage, and the target is engulfed. An engulfed target can't cast spells with a Verbal component, has the"
    + " Restrained condition, and takes 10 (3d6) Acid damage at the start of each of the cube's turns. Success: Half damage.</p>";
  const save = (effects=[]) => activity("save", {save: {ability: "dex", dc: {formula: "12"}}, effects,
    damage: {onSave: "none", parts: [{number: 3, denomination: 6, types: ["acid"]}]}});
  const restrained = [{_id: "held", name: "Restrained", statuses: ["restrained"]}];
  const engulf = convertItem(doc("feat", "Test Engulf", "test-engulf", {description: {value: text}, activities: {a: save([{_id: "held", onSave: false}])}},
    restrained));
  const [action] = actions(engulf);
  assert.deepEqual(action.system.ruleElements.find(rule => rule.id === "test-engulf-held-damage")?.data, {kind: "automation", event: "turn.started",
    around: {condition: "restrained", from: "it"}, action: {schemaVersion: 1, id: "action:test-engulf-held-damage", label: "Test Engulf",
      costs: {allOf: []}, damage: [{id: "turn-1", expression: {type: "dice", number: 3, faces: 6}, damageType: "acid", provenance: "additional"}]}});
  assert.ok(!engulf.notes.some(note => note.includes("start of each of its creature's turns")), "no longer by hand");
  assert.ok(!engulf.notes.some(note => note.includes("can't cast")), "its Verbal bar is no longer by hand");
  // The bar: a Forbid beside the hold's Restrained row, refusing a Verbal spell only while its creature is Restrained.
  const bar = action.system.definition.effects.find(effect => effect.slug === "test-engulf-barred-components");
  assert.deepEqual([bar?.saveOutcomePolicy, bar?.ruleElements], ["failure", [{schemaVersion: 1, id: "test-engulf-barred-components", type: "Forbid",
    predicate: {hasCondition: "restrained"}, data: {actions: {tagsAny: ["component:verbal"]}}}]]);
  const forbids = (tags, conditions) => forbiddingRule([{ruleElements: bar.ruleElements, source: {name: bar.name}}], {tags}, {conditions})?.name ?? null;
  assert.equal(forbids(["spell", "component:verbal"], ["restrained"]), "Test Engulf (can't cast)");
  assert.equal(forbids(["spell", "component:somatic"], ["restrained"]), null, "a silent spell is cast");
  assert.equal(forbids(["spell", "component:verbal"], []), null, "escaped: no bar");
  const unheld = convertItem(doc("feat", "Test Engulf", "test-engulf", {description: {value: text}, activities: {a: save()}}));
  assert.ok(unheld.notes.includes("save: the damage the target takes at the start of each of its creature's turns is by hand"), "no hold to reach it by");
  assert.ok(unheld.notes.includes("save: the spells the target can't cast are by hand"), "no condition to carry the bar");
  const blinded = convertItem(doc("feat", "Test Engulf", "test-engulf", {description: {value: text}, activities: {a: save([{_id: "held", onSave: false}])}},
    [{_id: "held", name: "Blinded", statuses: ["blinded"]}]));
  assert.ok(blinded.notes.includes("save: the spells the target can't cast are by hand"), "a condition that is no hold does not carry the bar");
  assert.ok(!JSON.stringify(blinded.items).includes("barred-components"));
  assert.ok(!JSON.stringify(unheld.items).includes("held-damage"));
  const mixed = convertItem(doc("feat", "Test Engulf", "test-engulf", {description: {value: text.replace("10 (3d6) Acid damage at", "10 (3d6) Acid plus 7 (2d6) Fire damage at")},
    activities: {a: save([{_id: "held", onSave: false}])}}, restrained));
  assert.ok(mixed.notes.includes("save: the damage the target takes at the start of each of its creature's turns is by hand"), "two amounts: by hand, not one");
  assert.ok(!JSON.stringify(mixed.items).includes("held-damage"));
  const carried = convertItem(doc("feat", "Test Engulf", "test-engulf", {description: {value: text}, activities: {a: save([{_id: "held", onSave: false}]),
    b: activity("damage", {_id: "actturn", activation: {type: "", override: false}, damage: {parts: [{number: 3, denomination: 6, types: ["acid"]}]}})}},
  restrained));
  assert.ok(!carried.notes.some(note => note.includes("start of each of its creature's turns")), "its own damage activity carries it");
  assert.ok(!JSON.stringify(carried.items).includes("held-damage"), "a swallower's damage activity is its own Trigger, not doubled");
});

test("the spell components a held target can't cast with are read from its words", () => {
  assertReads(barredComponentsOf, {none: [], reads: [
    {name: "verbal", text: "An engulfed creature can't cast spells with a Verbal component and is Restrained.", expected: ["component:verbal"]},
    {name: "curly apostrophe, two", text: "It can’t cast spells with a Somatic component, and it can't cast spells with a Material component.",
      expected: ["component:somatic", "component:material"]}],
  misses: [
    {name: "no bar", text: "A held creature is Restrained and can't speak."},
    {name: "a spell's own components", text: "Casting a spell that includes a Verbal component is impossible there."}]});
});

test("a held creature's damage at the start of each of its holder's turns is read from its words, never its own turns", () => {
  assertReads(holderTurnDamageOf, {
    reads: [
      {name: "written", text: "A held creature is Restrained and takes 7 (2d6) Fire damage at the start of each of the furnace's turns.",
        expected: {written: {number: 2, denomination: 6, bonus: "", types: ["fire"]}, own: false}},
      {name: "its own activity's", text: "It takes [[/damage average]] damage at the start of each of the [[lookup @name lowercase]]{monster}'s turns.",
        expected: {written: null, own: true}},
      {name: "another activity's", text: "It takes [[/damage average activity=abc]] damage at the start of each of the vine's turns.",
        expected: {written: null, own: false}},
      {name: "two types: neither part", text: "A held creature is Restrained and takes 10 (3d6) Acid plus 10 (3d6) Fire damage at the start of each of the vine's turns.",
        expected: {written: null, own: false}},
      {name: "an earlier hit's amount: neither", text: "It takes 10 (3d6) Acid damage when held and takes 7 (2d6) Fire damage at the start of each of the vine's turns.",
        expected: {written: null, own: false}}],
    misses: [
      {name: "its own turns", text: "A held creature takes 7 (2d6) Fire damage at the start of each of its turns."},
      {name: "the target's", text: "The target takes 7 (2d6) Fire damage at the start of each of the target's turns."},
      {name: "no damage", text: "It repeats the save at the start of each of the furnace's turns."}]});
});

test("a grapple's damage dnd5e fires at turn start, keyed to its holder's turns, is the holder's Trigger, not the target's effect", () => {
  const whelm = text => convertItem(doc("feat", "Test Whelm", "test-whelm", {description: {value: `<p>${text}</p>`}, activities: {
    a: activity("save", {save: {ability: "str", dc: {formula: "14"}}, effects: [{_id: "grab", onSave: false}], damage: {parts: []}}),
    b: activity("damage", {_id: "actturn", name: "Damage: Start of Turn", activation: {type: "turnStart", override: false},
      damage: {parts: [{number: 2, denomination: 8, types: ["bludgeoning"]}]}})}}, [{_id: "grab", name: "Grappled", statuses: ["grappled"]}]));
  const held = whelm("Failure: the target has the Grappled condition. Until the grapple ends, it takes [[/damage average activity=actturn]] damage"
    + " at the start of each of the [[lookup @name lowercase]]{monster}'s turns.");
  const [action] = actions(held);
  assert.equal(actions(held).length, 1, "the turn damage is no Action");
  const rule = action.system.ruleElements.find(entry => entry.id === "test-whelm-held-damage");
  assert.deepEqual([rule?.data.event, rule?.data.around, rule?.data.action.damage[0].expression, rule?.data.action.damage[0].damageType],
    ["turn.started", {condition: "grappled", from: "it"}, {type: "dice", number: 2, faces: 8}, "bludgeoning"]);
  assert.ok(!action.system.definition.effects.some(effect => effect.type === "effect"), "no turn damage on the target's own turns");
  const own = whelm("Failure: the target has the Grappled condition. Until the grapple ends, it takes [[/damage average activity=actturn]] damage"
    + " at the start of each of its turns.");
  assert.ok(!JSON.stringify(own.items).includes("held-damage"), "its own turns keep the target's effect");
  assert.equal(actions(own)[0].system.definition.effects.find(effect => effect.type === "effect").ruleElements[0].data.event, "turn.started");
});

test("an untimed condition a save's failure times in words lasts that long (a Sea Hag's Vile Appearance)", () => {
  const frightened = text => actions(convertItem(doc("feat", "Test Glare", "test-glare", {description: {value: `<p>${text}</p>`},
    activities: {a: activity("save", {save: {ability: "wis", dc: {formula: "11"}}, effects: [{_id: "frightened", onSave: false}]})}},
  [{_id: "frightened", name: "Frightened", statuses: ["frightened"]}])))[0].system.definition.effects.find(effect => effect.conditionId === "frightened");
  assert.deepEqual(frightened("Wisdom Saving Throw: DC 11. Failure: The target has the Frightened condition until the start of its next turn.").duration,
    {value: 1, units: "rounds", expiry: "targetTurnStart"});
  assert.equal(frightened("Wisdom Saving Throw: DC 11. Failure: The target has the Frightened condition.").duration, undefined);
});

test("a reaction for another creature hit near it targets that creature, not itself (a Shield Guardian's Protection)", () => {
  const protection = condition => actions(convertItem(doc("feat", "Test Protection", "test-protection", {description: {value: "<p>The wearer gains a +5 bonus to AC.</p>"},
    activities: {a: activity("utility", {activation: {type: "reaction", condition, override: false}, range: {units: "self", override: false},
      effects: [{_id: "protected"}]})}}, [{_id: "protected", name: "Protected", changes: [{key: "system.attributes.ac.bonus", mode: 2, value: "5"}],
    duration: {value: 1, units: "turns", expiry: "turnStart"}}])))[0];
  const guarded = protection("An attack roll hits the wearer of the guardian's amulet while the wearer is within 5 feet of the guardian");
  assert.deepEqual([guarded.system.definition.range, guarded.system.definition.targeting, guarded.system.definition.targetChoice],
    [{type: "ranged", normal: {value: 5, unit: "ft"}}, {type: "single", required: true, count: 1}, {from: "trigger-target"}]);
  valid(guarded);
  assert.deepEqual(guarded.flags.wildpath.conversion.notes, [], "nothing left by hand");
  assert.deepEqual(protection("An attack roll hits the guardian").system.definition.targeting, {type: "self"});
});

// The Trigger a protected hit gets: offered on a hostile hit on that creature within those feet, "the wearer" being a
// creature controlling it (synthetic wording, not book text).
test("a reaction protecting a creature hit near it is offered on that hit, the wearer being its controller (a Shield Guardian's Protection)", () => {
  const trigger = ([condition, response]) => {
    const item = actions(convertItem(doc("feat", "Test Ward", "test-ward", {description: {value: `<p>${response}</p>`},
      activities: {a: activity("utility", {activation: {type: "reaction", condition, override: false}, range: {units: "self", override: false}})}})))[0];
    return item?.system.ruleElements.find(rule => rule.type === "Trigger")?.data ?? null;
  };
  const near = feet => [{atMost: {path: "toTarget.{self}.distance", value: feet}}, {not: {equals: {path: "toTarget.{self}.self", value: true}}},
    {equals: {path: "toSource.{self}.hostile", value: true}}];
  const hit = more => ({kind: "reaction", event: "attack.hit", match: {phase: "interrupt", notSourceTokenId: "{self}"}, triggerPredicate: {all: more}});
  assertReads(trigger, {
    reads: [
      {name: "wearer", text: ["An attack roll hits the wearer of the sentinel's charm while the wearer is within 5 feet of the sentinel",
        "The wearer gains a +3 bonus to AC until the sentinel's next turn starts."],
      expected: hit([...near(5), {equals: {path: "toTarget.{self}.controlledBy", value: true}}])},
      {name: "ally", text: ["An attack roll hits an ally of the knight within 10 feet of it", "That ally gains a +2 bonus to AC against it."],
        expected: hit([...near(10), {equals: {path: "toTarget.{self}.hostile", value: false}}])},
      {name: "creature other than", text: ["An attack roll hits a creature other than the knight within 5 feet of it", "That ally has Resistance to it."],
        expected: hit(near(5))}
    ],
    misses: [
      {name: "its own benefit", text: ["An attack roll hits the wearer within 5 feet of the knight", "The knight takes the damage instead."]},
      {name: "its own hit", text: ["An attack roll hits the guardian", "The wearer gains a +5 bonus to AC."]},
      {name: "no distance", text: ["An attack roll hits the wearer of the charm", "The wearer gains a +5 bonus to AC."]}
    ]
  });
  // The wearer clause judged as the reaction provider's context gives it: only the controlled guardian's predicate holds.
  const {triggerPredicate} = trigger(["An attack roll hits the wearer of the charm while the wearer is within 5 feet of it", "The wearer gains a +5 bonus to AC."]);
  const context = controlledBy => ({toSource: {guard: {hostile: true}}, toTarget: {guard: {distance: 5, controlledBy}}});
  const bound = JSON.parse(JSON.stringify(triggerPredicate).replaceAll("{self}", "guard"));
  assert.equal(evaluatePredicate(bound, context(true)).ok, true, "its controller hit beside it");
  assert.equal(evaluatePredicate(bound, context(false)).ok, false, "another creature hit beside it");
});

test("\"One creature of your choice in the Line\" is one creature in the area (a Decanter of Endless Water's Geyser)", () => {
  const geyser = text => actions(convertItem(doc("feat", "Test Geyser", "test-geyser", {description: {value: `<p>${text}</p>`},
    activities: {a: activity("save", {range: {units: "self", override: false}, target: {override: false, template: {type: "line", size: "30", width: "1", units: "ft"}, affects: {}},
      save: {ability: "str", dc: {formula: "13"}}, damage: {onSave: "none", parts: [{number: 1, denomination: 4, types: ["bludgeoning"]}]}})}})))[0].system.definition.targeting;
  assert.deepEqual(geyser("Water gushes in a 30-foot Line. One creature of your choice in the Line must succeed on a DC 13 Strength saving throw or take 1d4 Bludgeoning damage."),
    {type: "area", count: 1, refinementPolicy: {requiresSelection: true}});
  assert.deepEqual(geyser("Each creature in the 30-foot Line must succeed on a DC 13 Strength saving throw or take 1d4 Bludgeoning damage."), {type: "area"});
  assert.deepEqual(geyser("Each creature of your choice in the Line makes a saving throw. One creature of your choice in that area regains 1d4 Hit Points.").count,
    undefined, "Land's Aid's heal is not its save's count");
});

// Session audit review: the reads above kept to the wording they mean.
test("a save keeps dnd5e's half for other halving words and for damage dealt whatever the save, and a half beside no success is not a success's", () => {
  const saving = (text, onSave, parts = [{number: 6, denomination: 6, types: ["fire"]}]) => actions(convertItem(doc("feat", "Test Burst", "test-burst",
    {description: {value: `<p>${text}</p>`}, activities: {a: activity("save", {save: {ability: "dex", dc: {formula: "14"}}, damage: {onSave, parts}})}})))[0]
    .system.definition.damage.map(component => component.saveOutcomePolicy?.success);
  for ( const halves of ["the damage is halved on a success.", "or half that amount on a success.", "(half on a success)."] ) {
    assert.deepEqual(saving(`A creature must succeed on a DC 14 Dexterity saving throw or take 6d6 Fire damage; ${halves}`, "half"), ["half"], halves);
  }
  assert.deepEqual(saving("The target takes 2d6 Cold damage and must succeed on a DC 12 Constitution saving throw or take 2d6 Poison damage.", "half",
    [{number: 2, denomination: 6, types: ["cold"]}, {number: 2, denomination: 6, types: ["poison"]}]), ["half", "half"], "dnd5e's half stands");
  assert.deepEqual(saving("Dexterity Saving Throw: DC 14. Failure: 6d6 Fire damage. Success: The target takes no damage. Undead take half damage from it.", "none"),
    ["none"], "a half beside no success");
  assert.deepEqual(saving("Dexterity Saving Throw: DC 14. Failure: 3d6 Poison damage. Constructs take half the damage on a failure.", "none"), ["none"]);
});

test("each-creature wording with a one-creature rider stays every creature, and a self-benefit ally-hit reaction stays self", () => {
  const cone = text => actions(convertItem(doc("feat", "Test Cone", "test-cone", {description: {value: `<p>${text}</p>`},
    activities: {a: activity("save", {range: {units: "self", override: false}, target: {override: false, template: {type: "cone", size: "60", units: "ft"}, affects: {}},
      save: {ability: "dex", dc: {formula: "15"}}, damage: {onSave: "half", parts: [{number: 8, denomination: 6, types: ["fire"]}]}})}})))[0].system.definition.targeting;
  assert.deepEqual(cone("Each creature in a 60-foot Cone makes a DC 15 Dexterity saving throw, taking 8d6 Fire damage on a failed save. One creature of your choice in the Cone also has the Blinded condition."),
    {type: "area"});
  assert.deepEqual(cone("Each creature in the Cone makes a save. You can then teleport one creature of your choice in the Cone up to 30 feet."), {type: "area"});
  const parry = text => actions(convertItem(doc("feat", "Test Parry", "test-parry", {description: {value: `<p>${text}</p>`},
    activities: {a: activity("utility", {activation: {type: "reaction", condition: "A creature hits an ally within 5 feet of the knight with an attack roll", override: false},
      range: {units: "self", override: false}, effects: [{_id: "guard"}]})}}, [{_id: "guard", name: "Guard", changes: [], duration: {value: 1, units: "turns", expiry: "turnStart"}}])))[0]
    .system.definition.targeting;
  assert.deepEqual(parry("The knight takes the damage instead and has Resistance to it."), {type: "self"});
  assert.deepEqual(parry("The ally gains a +2 bonus to AC against the attack.").type, "single");
});

test("gear and plural wording count as gaps; plain equipment and a kind's page are narrative; a lone concentration note is the gap", () => {
  const notes = (type, name, text, system={}) => convertItem(doc(type, name, name.toLowerCase().replace(/ /g, "-"), {description: {value: `<p>${text}</p>`}, ...system})).notes;
  assert.deepEqual(notes("equipment", "Test Mirror Cloak", "Any creature has Disadvantage on attack rolls against you.", {rarity: "rare"}), [SILENT_NOTE]);
  assert.deepEqual(notes("feat", "Test Shaping", "The chosen creatures succeed on their saving throws."), [SILENT_NOTE], "plural");
  assert.deepEqual(notes("feat", "Test Drinking", "It regains a number of Hit Points."), [SILENT_NOTE], "inflected");
  assert.deepEqual(notes("loot", "Test Quilt", "You have Advantage on saving throws against cold."), ["\"Test Quilt\" is passive or triggered (narrative): not automated"]);
  assert.deepEqual(notes("equipment", "Test Hat", "It is blue.", {rarity: "rare"}), []);
});

test("2024 worn items: Displacement off after damage and at Speed 0, Warmth's 2d8, no harm from a fall", () => {
  const rulesOf = (name, identifier) => {
    const result = convertItem(doc("equipment", name, identifier, {rarity: "rare", description: {value: "<p>You have Disadvantage.</p>"}}));
    assert.deepEqual(ruleIssues(result.items[0].system.ruleElements), [], name);
    return result.items[0].system.ruleElements;
  };
  const [mode, trigger] = rulesOf("Test Cloak", "cloak-of-displacement");
  const holds = (max, conditions=[]) => evaluatePredicate(mode.predicate, {conditions, actorSystem: {resources: {movement: {max}}}}).ok;
  assert.deepEqual([holds(30), holds(0), holds(30, ["displacement-suppressed"])], [true, false, false]);
  assert.deepEqual([trigger.data.event, trigger.data.action.effects[0].slug, trigger.data.action.effects[0].duration.expiry],
    ["damage.taken", "displacement-suppressed", "targetTurnStart"]);
  assert.equal(validateActionDefinition(trigger.data.action).ok, true);
  const [warmth] = rulesOf("Test Ring", "ring-of-warmth");
  assert.deepEqual([warmth.data.policy, warmth.data.match.tagsAll, warmth.data.action.rider.reduceDamage.dice], ["always", ["damage:cold"], {type: "dice", number: 2, faces: 8}]);
  assert.deepEqual(rulesOf("Test Band", "ring-of-feather-falling").map(({type, data}) => [type, data]), [["GrantImmunity", {from: ["fall"]}]]);
});

test("a feat with Actions keeps its passive rules on its feature, which count for its creature; Merge with Shadows ends as its creature acts, out of bright light only", () => {
  const boon = srdItem("boon-of-the-night-spirit-phbBoonoftheNigh");
  const {definition} = boon.system;
  const {system: {ruleElements}, type} = srdItem("boon-of-the-night-spirit-1jv9twj1d2tkxl00");
  assert.deepEqual([boon.system.ruleElements, type], [[], "feature"]);
  assert.deepEqual(definition.effects[0].metadata.endsWhen, ["acts"]);
  assert.equal(evaluatePredicate(definition.requires, {inBrightLight: true}).ok, false);
  assert.equal(evaluatePredicate(definition.requires, {}).ok, true);
  assert.deepEqual(ruleElements.map(rule => rule.type), ["GrantResistance"]);
  assert.equal(["psychic", "radiant"].some(type => ruleElements[0].data.damageTypes.includes(type)), false);
});

test("a feat asks the proficiencies its data offers as it is taken: Skilled's three skills or tools", () => {
  const [skilled] = convertItem(doc("feat", "Skilled", "skilled", {type: {value: "feat", subtype: "origin"}, advancement: {a: {type: "Trait", level: 0,
    title: "", configuration: {mode: "default", grants: [], choices: [{count: 3, pool: ["skills:*", "tool:*"]}]}}}})).items;
  assert.deepEqual(skilled.system.advancement, [{level: 0, type: "trait", title: null, grants: [], choices: [{count: 3, pool: ["skills:*", "tools:*"]}]}]);
  const shipped = srdItem("skilled-phbftSkilled0000");
  assert.deepEqual(shipped.system.advancement, skilled.system.advancement);
  const options = poolOptions(shipped.system.advancement[0].choices[0].pool, {skills: ["stealth"]});
  assert.ok(options.includes("skills:stealth") && options.includes("tools:thief"));
});

test("a feat asks its ability increase as it is taken: from the abilities it names, an Epic Boon's to 30; one with only Actions by its own feature", () => {
  const increase = (locked, extra={}) => ({asi: {_id: "asi", type: "AbilityScoreImprovement", configuration: {cap: 1, points: 1, locked, fixed: {str: 0}, ...extra}}});
  const feat = (name, identifier, system) => convertItem(doc("feat", name, identifier, {type: {value: "feat", subtype: "general"}, ...system}));
  const [wrestler] = feat("Wrestler", "wrestler", {advancement: increase(["con", "int", "wis", "cha"])}).items;
  const step = {level: 0, type: "improvement", title: "Ability Score Increase", points: 1, cap: 1, abilities: ["might", "agility"], fixed: {}};
  assert.deepEqual(wrestler.system.advancement, [step]);
  const boon = feat("Boon of Tests", "boon-of-tests", {advancement: increase(["con", "int", "wis", "cha"], {max: 30}),
    activities: {a: activity("utility", {name: "Shine", activation: {type: "bonus"}})}}).items;
  assert.deepEqual(boon.map(item => item.type), ["action", "feature"]);
  assert.deepEqual(boon[1].system.advancement, [{...step, max: 30}]);
  const [half] = feat("Half Feat", "half-feat", {advancement: increase([], {points: 0, fixed: {cha: 1}})}).items;
  assert.deepEqual(half.system.advancement[0].fixed, {presence: 1}, "2014: the ability it names");
  const [champion] = convertItem(doc("feat", "Test Champion", "test-champion", {type: {value: "class"}, advancement: increase([], {points: 0, fixed: {str: 4, con: 4}, max: 25})})).items;
  assert.deepEqual([champion.system.advancement[0].fixed, champion.system.advancement[0].max], [{might: 4, fortitude: 4}, 25], "a class feature's own");
  const [none] = feat("Plain Feat", "plain-feat", {}).items;
  assert.equal(none.system.advancement, undefined);
});

test("starting equipment: groups as options, picks by kind, a retired link by its label, the wealth last; what is missing is noted", () => {
  assertReads(equipmentGold, {
    reads: [{text: "Equipment: Choose A or B: (A) 2 Daggers, Parchment (10 sheets), Robe, 8 GP; or (B) 50 GP", expected: [8, 50]},
      {text: "Choose A, B, or C: (A) Mace, and 4 GP; (B) Robe; or (C) 155 GP", expected: [4, 0, 155]},
      {name: "a price is not a gift", text: "Choose A or B: (A) a ring worth 5 GP, a Robe; or (B) 50 GP", expected: [0, 50]}],
    misses: [{text: "Equipment: a holy symbol, a Robe, and a pouch containing 15 GP"}, {text: "You gain one of these: (A) 8 GP; or (B) 50 GP"}]
  });
  const source = {license: "CC-BY-4.0", rules: "2024"};
  const good = (_id, name, type, system={}) => ({_id, name, type, system});
  const equipment = [good("sword", "Sword", "weapon"), good("oil", "Oil", "consumable"), good("clothes", "Clothes, Traveler's", "equipment"), good("lute", "Lute", "tool", {type: {value: "music"}}),
    good("drum", "Drum", "tool", {type: {value: "music"}}), good("pipes", "Magic Pipes", "tool", {type: {value: "music"}, properties: ["mgc"]}),
    good("saw", "Saw", "tool", {type: {value: "art"}})];
  // A weapon became two Items; its other attack comes with it.
  const uuidOf = uuid => { const id = uuid.split(".").pop(); return equipment.some(({_id}) => _id === id) ? [id, ...(["sword", "oil"].includes(id) ? [`${id}-thrown`] : [])] : []; };
  const entry = (_id, group, type, extra={}, sort=0) => ({_id, group, type, sort, ...extra});
  const convert = (type, startingEquipment, extra={}) => convertProgression({_id: "testKit000000000", name: "Kit", type,
    system: {source, startingEquipment, ...extra}}, {uuidOf, equipment});
  const link = key => ({key: `Compendium.dnd5e.equipment24.Item.${key}`});
  const {item, notes} = convert("class", [entry("or", null, "OR"), entry("a", "or", "AND", {}, 1), entry("b", "or", "AND", {}, 2),
    entry("gp", "a", "currency", {key: "gp", count: 4}, 9), entry("s", "a", "linked", {...link("sword"), count: 8}, 1),
    entry("pick", "a", "OR", {}, 2), entry("art", "pick", "tool", {key: "art"}, 1), entry("music", "pick", "tool", {key: "music"}, 2),
    entry("gone", "b", "linked", link("gone")), entry("o", "b", "linked", link("oil"), 1)], {wealth: "155"});
  assert.deepEqual(item.system.advancement, [{level: 1, title: null, type: "equipment", classRestriction: "primary", options: [
    {items: [{uuids: ["sword"], count: 8}, {uuids: ["saw", "drum", "lute"]}], coins: {gp: 4}},
    {items: [{uuids: ["oil"]}, {uuids: ["oil-thrown"]}], coins: {}}, {items: [], coins: {gp: 155}}]}]);
  assert.deepEqual(notes, ["starting equipment: Compendium.dnd5e.equipment24.Item.gone was not converted"]);
  const retired = "@UUID[Compendium.dnd5e.items.Item.old]{Traveler's Clothes}";
  const background = convert("background", [entry("and", null, "AND"), entry("c", "and", "linked", {key: "Compendium.dnd5e.items.Item.old"})],
    {wealth: "50", description: {value: `<p>Choose A or B: (A) ${retired}, @UUID[Compendium.dnd5e.items.Item.tome]{Spellbook}, 14 GP; or (B) 50 GP</p>`}});
  assert.deepEqual(background.item.system.advancement, [{level: 0, title: null, type: "equipment",
    options: [{items: [{uuids: ["clothes"]}], coins: {gp: 14}}, {items: [], coins: {gp: 50}}]}]);
  assert.deepEqual(background.notes, ["starting equipment: Spellbook is not in the source (left out)"]);
  assert.deepEqual(convert("class", []).item.system.advancement, [], "none stored: no step");
  // A 2014 class: (the saw) or (a sword and 2 oils), then the lute or the drum, then 2 drums or the lute.
  const set = convert("class", [entry("one", null, "OR", {}, 1), entry("saw", "one", "linked", link("saw"), 1), entry("set", "one", "AND", {}, 2),
    entry("s", "set", "linked", link("sword"), 1), entry("c", "set", "linked", {...link("clothes"), count: 2}, 2),
    entry("two", null, "OR", {}, 2), entry("l", "two", "linked", link("lute"), 1), entry("d", "two", "linked", link("drum"), 2),
    entry("three", null, "OR", {}, 3), entry("dd", "three", "linked", {...link("drum"), count: 2}, 1), entry("ll", "three", "linked", link("lute"), 2)]);
  const [saw, kit, pick] = [[{uuids: ["saw"]}], [{uuids: ["sword"]}, {uuids: ["clothes"], count: 2}], {uuids: ["lute", "drum"]}];
  const [drums, lute] = [{uuids: ["drum"], count: 2}, {uuids: ["lute"]}];
  assert.deepEqual(set.item.system.advancement[0].options.map(({items}) => items),
    [[...saw, pick, drums], [...saw, pick, lute], [...kit, pick, drums], [...kit, pick, lute]], "each alternative is an option");
  assert.deepEqual(set.notes, []);
  // The text's gold goes by its letter, though the first letter is two options.
  const gold = convert("background", [entry("or", null, "OR"), entry("a", "or", "AND", {}, 1), entry("in", "a", "OR"), entry("saw", "in", "linked", link("saw"), 1),
    entry("dd", "in", "linked", {...link("drum"), count: 2}, 2), entry("b", "or", "linked", link("lute"), 2)],
  {description: {value: "<p>Choose A or B: (A) a saw or 2 drums, 8 GP; or (B) a lute, 5 GP</p>"}});
  assert.deepEqual(gold.item.system.advancement[0].options.map(({coins}) => coins.gp), [8, 8, 5]);
});

test("a book's starting equipment links the SRD pack's gear, not its Action", () => {
  const byUuid = new Map(packDocuments("srd-items").map(item => [`Compendium.wildpath.srd-items.Item.${item._id}`, item]));
  const good = (_id, name, type, value) => ({_id, name, type, system: {type: {value}}});
  const equipment = [good("phbtulTinkersToo", "Tinker's Tools", "tool", "art"), good("phbwepDagger0000", "Dagger", "weapon", "simpleM"),
    good("phbmusLute000000", "Lute", "tool", "music"), good("phbmusDrum000000", "Drum", "tool", "music")];
  const link = (_id, count) => ({_id, group: null, type: "linked", key: `Compendium.dnd5e.equipment24.Item.${_id}`, count});
  const uuidOf = srdItemUuids({phbsplFireball00: "Fireball", phbrgrFavoredEne: "Favored Enemy"});
  const {item, notes} = convertProgression({_id: "testTinker000000", name: "Tinker", type: "background", system: {source: {license: "CC-BY-4.0", rules: "2024"},
    startingEquipment: [link("phbtulTinkersToo"), link("phbwepDagger0000", 2), {_id: "music", group: null, type: "tool", key: "music"}]}}, {uuidOf, equipment});
  assert.deepEqual(item.system.advancement[0].options[0].items.map(({uuids}) => uuids.map(uuid => [byUuid.get(uuid).name, byUuid.get(uuid).type])),
    [[["Tinker's Tools", "gear"]], [["Dagger", "action"]], [["Drum", "gear"], ["Lute", "gear"]]]);
  assert.deepEqual(notes, []);
  const namesOf = id => uuidOf(`Compendium.dnd5e.spells24.Item.${id}`).map(uuid => byUuid.get(uuid).name);
  assert.deepEqual(namesOf("phbsplFireball00"), ["Fireball"], "not the Fireballs of wands and staffs");
  assert.deepEqual(namesOf("phbrgrFavoredEne").sort(), ["Favored Enemy: Hunter's Mark", "Favored Enemy: Hunter's Mark (Move Mark)"], "a feature that is only the spell it casts");
  assert.deepEqual(namesOf("notInTheSrdPack0"), []);
});

test("SRD classes and backgrounds: every one offers its starting equipment, all of it in the SRD packs", () => {
  const ids = new Set(packDocuments("srd-items").map(item => `Compendium.wildpath.srd-items.Item.${item._id}`));
  const holders = packDocuments("srd-classes").filter(item => ["class", "background"].includes(item.type));
  assert.equal(holders.length, 16);
  for ( const {name, system} of holders ) {
    const [step, ...more] = system.advancement.filter(entry => entry.type === "equipment");
    assert.ok(step && !more.length, name);
    assert.ok(step.options.every(option => option.coins.gp > 0), `${name}: each option has its gold`);
    assert.deepEqual(step.options.at(-1).items, [], name);
    assert.deepEqual(step.options.flatMap(option => option.items.flatMap(item => item.uuids)).filter(uuid => !ids.has(uuid)), [], name);
  }
});

test("no SRD Action both wears its target's armor down and lowers its AC", () => {
  const both = [];
  for ( const document of ["srd-items", "srd-creatures"].flatMap(packDocuments) ) {
    for ( const {name, system} of document.items ?? [document] ) {
      const effects = system?.definition?.effects ?? [];
      if ( effects.some(effect => effect.wear) && effects.some(effect => effect.ruleElements?.some(rule => (rule.type === "Modifier")
        && rule.data.domains.includes("defense.ac") && (rule.data.value < 0))) ) both.push(`${document.name}: ${name}`);
    }
  }
  assert.deepEqual(both, []);
});

test("an enchantment for its bearer and allies nearby shares its roll modes as an aura (Weapon of Warning)", () => {
  assertReads(alliesWithin, {
    reads: [{text: "While you are attuned to it, you and allies within 30 feet of you gain the following benefits.", expected: 30}],
    misses: [{name: "its bearer alone", text: "While you are attuned to it, you gain the following benefits."},
      {name: "allies told something else", text: "You and allies within 30 feet of you hear a bell."}]
  });
  const rules = words => actions(convertItem(doc("weapon", "Bell Blade", "bell-blade", {description: {value: `<p>${words}</p>`},
    activities: {a: activity("enchant", {effects: [{_id: "bell", riders: {effect: ["ready"]}}]})}}, [
    {_id: "bell", name: "Bell Blade", type: "enchantment", system: {changes: [{key: "system.magicalBonus", value: "1", type: "add"}]}},
    {_id: "ready", name: "Ready", system: {changes: [{key: "system.attributes.init.roll.mode", value: "1", type: "add"}]}}])))[0]
    .system.definition.enchant.effects[0].ruleElements;
  const shared = rules("You and allies within 30 feet of you gain the following benefits.");
  assert.deepEqual(shared.map(rule => rule.type), ["Modifier", "Modifier", "Aura"], "its own bonus stays its bearer's");
  assert.deepEqual([shared[2].data.radius, shared[2].data.affects, shared[2].data.ruleElements.map(rule => [rule.type, rule.data])],
    [30, "allies", [["RollMode", {domains: ["initiative"], mode: "advantage"}]]]);
  assert.deepEqual(ruleIssues(shared), []);
  assert.deepEqual(rules("You gain the following benefits.").map(rule => rule.type), ["Modifier", "Modifier", "RollMode"]);
});

test("a stat block's Reactions are offered: a Riposte, a gaze at a turn's start, a weapon that corrodes; one with no Trigger says so", () => {
  const ooze = doc("feat", "Corrosive Form", "corrosive-form", {description: {value: "<p>Any nonmagical weapon takes a cumulative −1 penalty to attack rolls "
    + "immediately after dealing damage to the gray ooze and coming into contact with it. The weapon is destroyed if the penalty reaches −5.</p>"}});
  const [rule] = convertItem(ooze).items[0].system.ruleElements;
  assert.deepEqual([rule.data.event, rule.data.match.tagsAll, rule.data.policy, rule.data.action.effects[0].wear],
    ["damage.applied", ["hit", "melee"], "always", {weapon: 5, struck: true}]);
  assert.deepEqual(ruleIssues([rule]), []);
  assert.equal(corrosiveRule("The weapon is destroyed if the penalty reaches −5.", "Corrosive Form"), null);

  const riposte = text => riposteAnswer(text);
  const said = "Trigger: The pirate is hit by a melee attack roll while holding a weapon. Response: The pirate adds 3 to its AC against that attack, "
    + "possibly causing it to miss. On a miss, the pirate makes one Rapier attack against the triggering creature if within range.";
  assert.deepEqual([riposte(said).attackPenalty.bonus.value, riposte(said).uses[0].when], [3, "missed"]);
  assert.equal(riposte(said.replace("On a miss, ", "")), null, "a Parry");

  const gaze = trigger => convertItem(doc("feat", "Gaze", "gaze", {description: {value: `<p>Trigger: A creature the devil can see ${trigger} 30 feet of the devil `
    + "and can see the devil.</p><p>Failure: The target has the Frightened condition until the end of its turn.</p>"},
  activities: {a: activity("save", {activation: {type: "reaction"}, target: {template: {type: "radius", size: "30", units: "ft"}},
    save: {ability: "wis", dc: {formula: "15"}}, damage: {parts: []}, effects: [{_id: "scared", onSave: false}]})}},
  [{_id: "scared", name: "Frightened", statuses: ["frightened"], duration: {turns: 1}, system: {changes: []}}]));
  const [answer] = actions(gaze("starts its turn within"));
  valid(answer);
  const [trigger] = answer.system.ruleElements;
  assert.deepEqual([trigger.data.event, trigger.data.around, trigger.data.action.costs.allOf[0].capability, trigger.data.action.configuration[0].id],
    ["turn.started", {radius: 30, affects: "enemies", on: "others"}, "reaction", "use"]);
  assert.equal(trigger.data.action.range, undefined, "its `around` measures; a \"self\" range would refuse the creature it reached");
  assert.deepEqual(answer.system.definition.effects[0].duration, {value: 0, units: "turns", expiry: "turnEnd"}, "until that turn ends");
  assert.deepEqual(ruleIssues([trigger]), []);
  const silent = gaze("sneezes within");
  assert.ok(silent.notes.includes("reaction: when it is used is by hand"), silent.notes.join());
});

test("an instantaneous spell leaves its Difficult Terrain until its caster's next turn (Ice Storm), and nothing that repeats", () => {
  const storm = srdItem("ice-storm").system.definition;
  assert.deepEqual(storm.area.persistence, {duration: {unit: "turnEnd", value: 1}, concentration: false, difficultTerrain: {types: ["ice"]}, surface: "ice",
    elevation: {bottom: 0, top: 0}, triggers: []});
  assert.equal(storm.damage.length, 2, "the cast's own damage stays");
  assert.equal(storm.save.ability, "agility");
});

test("Wall of Fire's ring is hollow, and the side its caster picks burns 10 feet past it as a turn ends; a Cylinder with no width stays filled", () => {
  const ring = srdItem("wall-of-fire-create-ring-");
  assert.deepEqual([ring.system.definition.area.size.value, ring.system.definition.area.width], [10, {value: 5, unit: "ft"}]);
  for ( const item of [ring, srdItem("wall-of-fire-create-wall-")] ) {
    const {definition} = item.system;
    assert.deepEqual([item.flags.wildpath.conversion.notes, validateActionDefinition(definition).errors], [[], []]);
    const pools = [{id: "spell-slot.6", value: 1, max: 1}];
    const {configuration} = resolveActionConfiguration({definition, actorSystem: {resources: {action: {value: 1, max: 1}}, pools},
      choices: {side: "other", "spell-slot": {resourceId: "spell-slot.6"}}});
    const {margin, triggers} = configuration.effectiveDefinition.area.persistence;
    const [burns] = margin.persistence.triggers;
    assert.deepEqual([margin.distance, margin.side, burns.on, burns.action.damage[0].expression.number], [10, "other", ["turn.ended"], 7], "2d8 more from a level 6 slot");
    assert.ok(burns.action.tags.includes("spell:wall-of-fire"));
    assert.deepEqual(triggers.map(trigger => [trigger.on, trigger.once]), [[["area.entered"], "turn"]], "the wall itself burns whoever enters it; as a turn ends, the margin does");
  }
  assert.equal(srdItem("ice-storm").system.definition.area.width, undefined);
});
