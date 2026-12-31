import {test} from "node:test";
import assert from "node:assert/strict";
import {convertItem} from "../scripts/content/dnd5e-to-wildpath.mjs";
import {validateActionDefinition} from "../module/helpers/action-definitions.mjs";
import {resolveActionConfiguration} from "../module/helpers/action-configuration.mjs";
import {effectGrantedItems} from "../module/helpers/effect-sources.mjs";
import {actionFacts, forbiddingRule} from "../module/helpers/rule-elements.mjs";
import {SRD, id, spellActivity as activity, valid} from "./fixtures/converter-reads.mjs";
import {packed, srdItem, packFiles} from "./fixtures/packed.mjs";

// Wave E C12 (effect-grants-action, the converter): an Action a spell's effect gives its holder, read from its wording.
// Synthetic documents in dnd5e 6.x's shape (mechanics only); the wording is the SRD's.

const BREATH = "<p>You touch one willing creature, and choose Acid, Cold, Fire, Lightning, or Poison. Until the spell ends, the target"
  + " can take a Magic action to exhale a 15-foot Cone. Each creature in that area makes a Dexterity saving throw, taking 3d6 damage"
  + " of the chosen type on a failed save or half as much damage on a successful one.</p><p><strong>Using a Higher-Level Spell Slot."
  + " </strong>The damage increases by 1d6 for each spell slot level above 2.</p>";
const followUp = (name, data={}) => activity("actfollowup00000", "save", {name, activation: {type: "action", override: true, condition: ""},
  consumption: {targets: [], spellSlot: false}, range: {override: true, units: "self"},
  target: {override: true, prompt: true, template: {type: "cone", size: "15", units: "ft"}, affects: {type: "creature"}},
  damage: {onSave: "half", parts: [{number: 3, denomination: 6, bonus: "", types: ["acid", "cold", "fire", "lightning", "poison"],
    custom: {enabled: false, formula: ""}, scaling: {mode: "whole", number: 1, formula: ""}}]},
  save: {ability: "dex", dc: {calculation: "spellcasting", formula: ""}}, ...data});
const breath = ({text=BREATH, range="touch", exhale=followUp("Exhale")}={}) => convertItem({_id: id("Dragon's Breath"),
  name: "Dragon's Breath", type: "spell", img: "icons/svg/item-bag.svg", effects: [],
  system: {source: SRD, identifier: "dragons-breath", description: {value: text}, level: 2, school: "trs",
    properties: ["vocal", "somatic", "material", "concentration"], preparation: {mode: "prepared"}, activation: {type: "bonus"},
    duration: {value: "1", units: "minute"}, range: {units: range}, target: {affects: {type: "willing", count: "1"}},
    activities: {c: activity("actcast000000000", "utility", {name: "Cast", activation: {type: "bonus", override: false, condition: ""}}),
      e: exhale}}});

test("Dragon's Breath: its exhale is an Action its effect gives the willing creature it touches, no document of its own", () => {
  const result = breath();
  assert.deepEqual(result.items.map(item => item.name), ["Dragon's Breath (Cast)"], "the exhale is folded into the cast");
  const [cast] = result.items;
  assert.deepEqual(cast.flags.wildpath.conversion.notes, [], "neither \"not automated (utility)\" nor \"concentration ... by hand\"");
  const definition = cast.system.definition;
  valid(definition);
  assert.deepEqual([definition.range, definition.targeting], [{type: "touch", distance: {value: 5, unit: "ft"}},
    {type: "single", required: true, count: 1, notHostile: true, selfIfNone: true}]);
  assert.equal(definition.concentration, undefined, "its effect is what the caster concentrates on");
  assert.deepEqual(definition.configuration.map(choice => [choice.id, choice.effects]),
    [["spell-slot", [{type: "bindChoice"}]], ["damage-type-1", [{type: "bindChoice"}]]], "the type is chosen as it is cast");
  const [effect] = definition.effects;
  assert.deepEqual([effect.type, effect.name, effect.concentration, effect.duration], ["effect", "Dragon's Breath", true,
    {value: 1, units: "minutes"}]);
  const [entry] = effect.grantedActions;
  assert.equal(entry.name, "Dragon's Breath (Exhale)");
  const exhale = entry.system.definition;
  assert.deepEqual(exhale.costs, {allOf: [{capability: "action", amount: 1}]});
  assert.equal(exhale.configuration, undefined, "no cast-level or damage type choice of its own");
  assert.equal(exhale.metadata.followUp, true, "using it is not a cast");
  assert.deepEqual(exhale.tags, ["spell", "school:transmutation", "spell:dragons-breath", "damage:{{damage-type-1}}"], "no components");
  assert.equal(exhale.save.dc.fromSource, true, "its caster's DC");
  assert.equal(exhale.damage[0].damageType, "{{damage-type-1}}");
  assert.deepEqual(exhale.damage[0].expression.key, {type: "constant", value: "{{spell-slot}}"});
  assert.deepEqual(Object.keys(exhale.damage[0].expression.rows), ["2", "3", "4", "5", "6", "7", "8", "9"]);

  // Cast at slot 4 with Fire: its holder's exhale deals 5d6 fire at the caster's DC, a valid Action.
  const resolved = resolveActionConfiguration({definition: validateActionDefinition(definition).definition,
    actorSystem: {resources: {bonus: {value: 1, max: 1}}, pools: [{id: "spell-slot.4", value: 1, max: 1}]},
    choices: {"spell-slot": {resourceId: "spell-slot.4"}, "damage-type-1": "fire"}});
  assert.equal(resolved.ok, true, JSON.stringify(resolved.errors));
  const landed = {id: "effect-1", system: {level: 1}, flags: {wildpath: {conditionEffect: {conditionId: "dragons-breath",
    sourceRef: "Actor.caster", definition: {...resolved.configuration.effectiveDefinition.effects[0], custom: true}}}}};
  const caster = {system: {spellcasting: {modifier: 4}, attributes: {proficiency: 3}, details: {level: 7}}};
  const {items, refused} = effectGrantedItems(landed, {fromUuidSync: () => caster, randomID: () => "granted"});
  assert.deepEqual(refused, []);
  const granted = items[0].system.definition;
  assert.deepEqual(granted.save.dc, {value: 15});
  assert.deepEqual(granted.damage[0].expression.rows["4"], {type: "dice", number: 5, faces: 6});
  assert.deepEqual(granted.damage[0].expression.key, {type: "constant", value: 4});
  assert.equal(granted.damage[0].damageType, "fire");
  assert.ok(granted.tags.includes("damage:fire"));
  assert.equal(exhale.metadata.castLevel, "{{spell-slot}}");
  assert.equal(actionFacts(granted).castLevel, 4, "judged at its cast's slot (a Globe's bar), not the spell's own 2nd level");
});

test("a follow-up is left its own document without the wording, at range, or when it is the effect's way out", () => {
  const names = result => result.items.map(item => item.name);
  assert.deepEqual(names(breath({text: BREATH.replace("the target can take a Magic action to exhale", "you can exhale")})),
    ["Dragon's Breath (Cast)", "Dragon's Breath (Exhale)"], "no \"the target can take\"");
  assert.deepEqual(names(breath({range: "ft"})), ["Dragon's Breath (Cast)", "Dragon's Breath (Exhale)"], "not a touch");
  // Ensnaring Strike's "it can take an action to make a Strength (Athletics) check" frees it; nothing is given.
  const ensnared = breath({text: "<p>Until the spell ends, it can take an action to make a Strength (Athletics) check against your"
    + " spell save DC.</p>", exhale: followUp("Escape")});
  assert.deepEqual(names(ensnared), ["Dragon's Breath (Cast)", "Dragon's Breath (Escape)"]);
  // Only its caster's marker, which its later use requires (gateFollowUps).
  assert.deepEqual(ensnared.items[0].system.definition.effects.map(effect => [effect.appliesTo, effect.grantedActions]), [["source", undefined]]);
  // A type its text never has chosen at the cast is asked at each use.
  const unchosen = breath({text: BREATH.replace(", and choose Acid, Cold, Fire, Lightning, or Poison", "")});
  const exhale = unchosen.items[0].system.definition.effects[0].grantedActions[0].system.definition;
  assert.deepEqual(exhale.configuration.map(choice => choice.id), ["damage-type-1"]);
  assert.deepEqual(unchosen.items[0].system.definition.configuration.map(choice => choice.id), ["spell-slot"]);
  // A follow-up whose cast level does more than scale its damage (its Cone growing) keeps its own document, so that growth
  // is not lost with its cast-level choice.
  const widening = followUp("Exhale", {target: {override: true, prompt: true, affects: {type: "creature"},
    template: {type: "cone", size: "@item.level * 5 + 5", units: "ft"}}});
  assert.deepEqual(names(breath({exhale: widening})), ["Dragon's Breath (Cast)", "Dragon's Breath (Exhale)"]);
  // Damage growing in a way no slot table gives (other dice) is folded and noted.
  const odd = followUp("Exhale");
  odd.damage.parts[0].scaling = {mode: "whole", number: null, formula: "1d8"};
  const [cast] = breath({exhale: odd}).items;
  assert.deepEqual(cast.flags.wildpath.conversion.notes, ["\"Dragon's Breath (Exhale)\": its damage growing with a higher spell slot is by hand"]);
  assert.deepEqual(cast.system.definition.effects[0].grantedActions[0].system.definition.damage[0].expression,
    {type: "dice", number: 3, faces: 6}, "its base dice, unscaled");
});

const BERRIES = "<p>@UUID[Compendium.dnd5e.spells24.Item.phbutlMagicalBer]{Ten berries} appear in your hand and are infused with"
  + " magic for the duration. A creature can take a Bonus Action to eat one berry. Eating a berry restores 1 Hit Point, and the berry"
  + " provides enough nourishment to sustain a creature for one day.</p><p>Uneaten berries disappear when the spell ends.</p>";
const goodberry = (text=BERRIES) => convertItem({_id: id("Goodberry"), name: "Goodberry", type: "spell", img: "icons/svg/item-bag.svg",
  effects: [], system: {source: SRD, identifier: "goodberry", description: {value: text}, level: 1, school: "con",
    properties: ["vocal", "somatic", "material"], preparation: {mode: "prepared"}, activation: {type: "action"},
    duration: {value: "24", units: "hour"}, range: {units: "self"}, target: {affects: {}},
    activities: {c: activity("actcast000000000", "utility", {name: "Create Berries"})}}});
// The potion's shape has its holder pay for whoever eats, which the text does not say.
const FED = "\"Goodberry (Eat)\": its holder uses one on itself or a creature within 5 feet, paying the cost; another creature using one"
  + " itself is by hand";

test("Goodberry: its berries are a separate self effect giving a potion-shaped Eat with its own pool of ten", () => {
  const [cast] = goodberry().items;
  const definition = cast.system.definition;
  valid(definition);
  assert.deepEqual([definition.range, definition.targeting], [{type: "self"}, {type: "self"}]);
  const [effect] = definition.effects;
  assert.deepEqual([effect.name, effect.stack, effect.duration], ["Goodberry", "separate", {value: 24, units: "hours"}],
    "each casting its own batch with its own clock");
  const [entry] = effect.grantedActions;
  assert.equal(entry.name, "Goodberry (Eat)");
  assert.deepEqual(entry.system.ruleElements, [{schemaVersion: 1, id: "goodberry-uses", type: "GrantResource", data: {
    resourceId: "goodberry.{item}", label: "Goodberry", maximum: {type: "constant", value: 10}, recovery: "none"}}]);
  const eat = entry.system.definition;
  assert.deepEqual(eat.costs, {allOf: [{capability: "bonus-action", amount: 1}, {capability: "goodberry.{item}", amount: 1}]});
  assert.deepEqual([eat.range, eat.targeting], [{type: "touch", distance: {value: 5, unit: "ft"}},
    {type: "single", required: true, count: 1, notHostile: true, selfIfNone: true}], "a potion's shape");
  assert.deepEqual(eat.healing, [{id: "healing-1", expression: {type: "constant", value: 1}, healingType: "healing"}]);
  assert.deepEqual(cast.flags.wildpath.conversion.notes, [FED, "\"Goodberry (Eat)\": what else its text says using one does is by hand"],
    "who pays, and the nourishment");
  // Its Item, once the effect lands: its own pool, a valid Action.
  const landed = {id: "effect-1", system: {level: 1}, flags: {wildpath: {conditionEffect: {conditionId: "goodberry",
    definition: {...effect, custom: true}}}}};
  const {items, refused} = effectGrantedItems(landed, {fromUuidSync: () => null, randomID: () => "batch1"});
  assert.deepEqual(refused, []);
  assert.deepEqual(items[0].system.definition.costs.allOf[1], {capability: "goodberry.batch1", amount: 1});
  assert.equal(items[0].system.ruleElements[0].data.resourceId, "goodberry.batch1");
});

test("conjured things are read only with all three sentences, and without more to say only who pays is noted", () => {
  const notes = result => result.items[0].flags.wildpath.conversion.notes;
  assert.match(notes(goodberry(BERRIES.replace(" Eating a berry restores 1 Hit Point, and", ""))).join(), /^not automated \(utility\)/u);
  assert.match(notes(goodberry(BERRIES.replace("to eat one berry", "to eat one apple"))).join(), /^not automated \(utility\)/u,
    "what is used must be what heals");
  assert.deepEqual(notes(goodberry(BERRIES.replace(", and the berry provides enough nourishment to sustain a creature for one day", ""))), [FED]);
});

test("the reconverted SRD: Dragon's Breath's grant, no Exhale document, Draconic Sorcery's list, Goodberry", () => {
  const cast = srdItem("dragon-s-breath-cast-phbsplDragonsBre").system.definition;
  valid(cast);
  assert.equal(cast.effects[0].grantedActions[0].system.definition.id, "action:srd-dragon-s-breath-exhale", "its id kept");
  assert.equal(packFiles("srd-items").includes("dragon-s-breath-exhale-1umetkc14r8jgq00.json"), false);
  const granted = packed("srd-classes", "draconic-sorcery-phbscrDraconicSo").system.advancement.flatMap(entry => entry.items ?? []);
  assert.ok(granted.includes("Compendium.wildpath.srd-items.Item.phbsplDragonsBre"));
  assert.ok(!granted.some(uuid => uuid.endsWith("1umetkc14r8jgq00")), "the folded Exhale is no longer granted");
  const berries = srdItem("goodberry-phbsplGoodberry0").system.definition;
  valid(berries);
  assert.equal(berries.effects[0].grantedActions[0].name, "Goodberry (Eat)");
});

test("the reconverted SRD: what a summon activity's effects give its creatures", () => {
  const summonOf = path => {
    const {definition} = packed(...path.split("/")).system;
    valid(definition);
    return definition.summon;
  };
  const gives = path => summonOf(path).rules.map(({type, data}) => [type, data]);
  const steed = summonOf("srd-items/find-steed-summon-flying-steed-lvtqg5s88bmz0000");
  assert.deepEqual(steed.rules.map(({type, data}) => [type, data]), [["GrantMovement", {mode: "fly", distance: 60}]]);
  // From a level 4 slot: a lower one brings none of its creatures.
  assert.ok(steed.counts.every(({count}) => (count.default.value === 0) && (Object.keys(count.rows).join() === "4")));
  assert.equal(summonOf("srd-items/find-steed-summon-steed-phbsplFindSteed0").rules, undefined);
  for ( const horn of ["horn-of-valhalla-dmgHornofValhall", "brass-horn-of-valhalla-dmgBrassHornOfVa", "bronze-horn-of-valhalla-dmgBronzeHornOfV",
    "iron-horn-of-valhalla-dmgIronHornOfVal", "silver-horn-of-valhalla-dmgSilverHornOfV"] ) {
    assert.deepEqual(gives(`srd-items/${horn}`), [["ConditionImmunity", {conditions: ["charmed", "frightened"]}]], horn);
  }
  assert.deepEqual(gives("srd-items/onyx-dog-dmgFwpOnyxDogRar"), [["GrantLanguage", {language: "common"}], ["GrantSense", {sense: "blindsight", range: 60}],
    ["AbilityScore", {ability: "intellect", mode: "upgrade", value: 8}]]);
  // dnd5e gives the swimming familiar its flying one's effect; its text says "either a Fly Speed or a Swim Speed".
  assert.deepEqual(["flight-phbinvInvestment", "swimming-14w89b0y6gpd6000"].map(name => gives(`srd-items/investment-of-the-chain-master-find-familiar-with-${name}`)[0][1]),
    [{mode: "fly", distance: 40}, {mode: "swim", distance: 40}]);
  const treant = packed("srd-creatures", "treant-mmTreant00000000").items.find(item => item.name === "Animate Trees").system.definition;
  valid(treant);
  assert.deepEqual(treant.summon.rules.slice(0, 2).map(({data}) => data), [{ability: "presence", mode: "override", value: 1}, {ability: "intellect", mode: "override", value: 1}]);
  const tree = {ruleElements: treant.summon.rules};
  assert.deepEqual([treant.id, "action:slam"].map(id => Boolean(forbiddingRule([tree], {...treant, id}))), [true, false], "a tree animates no trees");
  const troll = packed("srd-creatures", "troll-mmTroll000000000").items.find(item => item.name.startsWith("Loathsome")).system.definition;
  assert.equal(troll.summon.rules, undefined, "its Exhaustion is the troll's, not the limb's");
});

test("the SRD's Troll and Troll Limb regenerate by their own text, not the Oni's, and losing a limb costs no Action", () => {
  for ( const [path, amount] of [["troll-mmTroll000000000", 15], ["troll-limb-mmTrollLimb00000", 5]] ) {
    const {event, stoppedBy, deferDeath, action} = packed("srd-creatures", path).items.find(item => item.name === "Regeneration").system.ruleElements[0].data;
    assert.deepEqual([event, stoppedBy, deferDeath, action.healing[0].expression.value], ["turn.started", ["acid", "fire"], true, amount], path);
  }
  const limbs = packed("srd-creatures", "troll-mmTroll000000000").items.find(item => item.name === "Loathsome Limbs").system.definition;
  assert.deepEqual(limbs.costs, {allOf: []});
});
