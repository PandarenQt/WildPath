import {test} from "node:test";
import assert from "node:assert/strict";
import {bindingOf, convertItem, namedBases, situationalCheckRules, withUseInText} from "../scripts/content/dnd5e-to-wildpath.mjs";
import {ineligibleTarget} from "../module/adapters/foundry-v14-senses.mjs";
import {commonAction} from "../module/helpers/common-actions.mjs";
import {markedBy} from "../module/helpers/effect-sources.mjs";
import {endEffectsOnTargets} from "../module/resolvers/foundry-multiplayer-runtime.mjs";
import {activity, assertReads, SRD, valid} from "./fixtures/converter-reads.mjs";
import {srdItem} from "./fixtures/packed.mjs";

// Items whose dnd5e data leaves out or contradicts what their own text says about using them.
const spend = {targets: [{type: "itemUses", value: "1", target: ""}]};
const effect = (name, value=null) => ({_id: "testEffect000001", name, transfer: false, disabled: false, statuses: [], changes: [], duration: {value, units: "seconds"}});
const item = (text, {name="Test Thing", type="consumable", kind="potion", uses={max: "1", autoDestroy: true}, activities=[activity("utility", {consumption: spend})],
  effects=[], attunement=""}={}) => ({_id: "testItemUse00001", name, type, effects, system: {source: SRD, properties: ["mgc"], type: {value: kind}, uses, attunement,
  description: {value: `<p>${text}</p>`}, activities: Object.fromEntries(activities.map((entry, index) => [`a${index}`, entry]))}});
const first = document => Object.values(document.system.activities)[0];
const costs = prefix => srdItem(prefix).system.definition.costs.allOf.map(cost => cost.capability);

test("an effect lasts as long as its text says, rolled where it says dice", () => {
  const lasts = (text, effects=[effect("Charmed", 600)]) => {
    const [row] = withUseInText(item(text, {effects})).effects;
    return (row.duration.value === 600) ? null : [row.duration.value, row.duration.units];
  };
  assertReads(lasts, {reads: [
    {text: "For 1 minute after you drink this potion, you have Resistance to all damage.", expected: [60, "seconds"]},
    {text: "You are charmed by that creature and have the &amp;Reference[Charmed apply=false] condition for 1 hour.", expected: [3600, "seconds"]},
    {text: "Creatures have the Charmed condition for 2d4 minutes.", expected: ["2d4", "minutes"]},
    {text: "It must succeed or have the &amp;Reference[Charmed] condition for [[/r 4d6]] hours.", expected: ["4d6", "hours"]}],
  misses: [{text: "You have the Charmed condition for 10 minutes."}, {text: "You have the Poisoned condition for 1 hour."},
    {text: "It has the Charmed condition for 1 minute."}, {text: "You have the Charmed condition for 1 hour and have the Poisoned condition for 1 minute."}]});
  assert.equal(lasts("You have the Charmed condition for 1 hour.", [effect("Charmed", 600), effect("Other", 600)]), null, "which of two is not said");
  const duration = prefix => srdItem(prefix).system.definition.effects[0].duration;
  assert.equal(duration("potion-of-invulnerability").value, 60);
  assert.equal(duration("philter-of-love").value, 3600);
  assert.deepEqual(duration("dust-of-disappearance"), {value: {type: "dice", number: 2, faces: 4}, units: "minutes"});
  assert.deepEqual(duration("torpor"), {value: {type: "dice", number: 4, faces: 6}, units: "hours"});
});

test("a potion is drunk as a Bonus Action and used up; an oil takes the minutes it says", () => {
  const type = (text, options) => first(withUseInText(item(text, options))).activation.type;
  assert.equal(type("When you drink this potion, you feel well."), "bonus");
  assert.equal(type("When you drink this potion, you feel well.", {kind: "poison"}), "action", "no potion");
  assert.equal(type("When you drink this potion, you can exhale fire.", {activities: [activity("utility")], uses: {max: "3"}}), "action", "an Action that spends none of it");
  for ( const prefix of ["potion-of-giant-strength-cloud", "potion-of-giant-strength-hill", "potion-of-resistance", "potion-of-longevity", "elixir-of-health"] ) {
    assert.deepEqual(costs(prefix).map((cost, index) => (index ? "itself" : cost)), ["bonus-action", "itself"], prefix);
  }
  const spent = first(withUseInText(item("It is gone.", {activities: [activity("utility")]})));
  assert.deepEqual(spent.consumption.targets, spend.targets, "used up by its one use");
  assert.deepEqual(first(withUseInText(item("It is here.", {activities: [activity("utility")], uses: {max: "3"}}))).consumption.targets, []);
  for ( const [prefix, value] of [["oil-of-etherealness", 10], ["oil-of-sharpness-apply-oil-to-weapon", 1], ["oil-of-slipperiness-freedom", 10]] ) {
    const {definition} = srdItem(prefix).system;
    assert.deepEqual([definition.longUse, definition.costs.allOf.length], [{value, units: "minutes"}, 1], prefix);
  }
  assert.equal(srdItem("oil-of-slipperiness-grease").system.definition.longUse, undefined, "poured as a Magic action");
});

test("attunement its opening line asks, and a use until dawn, are read from the text", () => {
  const attunement = text => withUseInText(item(text, {type: "equipment"})).system.attunement || null;
  assertReads(attunement, {reads: [{text: "<em>Wondrous Item, Legendary (Requires Attunement)</em>", expected: "required"}],
    misses: [{text: "<em>Wondrous Item, Rare</em>"}, {text: "Wondrous Item, Rare</p><p>A copy (Requires Attunement) exists."}]});
  assert.equal(srdItem("crystal-ball-of-true-seeing").system.attunement, "required");
  const optional = (text, type) => { const own = item(text, {type}); return withUseInText({...own, system: {...own.system, attunement: "optional"}}).system.attunement; };
  assert.deepEqual([optional("(requires attunement by a druid)", "equipment"), optional("(requires attunement)", "weapon"), optional("A plain bow.", "weapon")],
    ["required", "required", "optional"], "optional in its data, asked for by its opening line");
  const daily = text => withUseInText(item(text, {name: "Iron Bands", type: "equipment", uses: {max: ""}, activities: [activity("attack")]})).system.uses.max || null;
  assertReads(daily, {reads: [{text: "Once the bands are used, they can't be used again until the next dawn.", expected: "1"}],
    misses: [{text: "Once the lamp is used, it can't be used again until the next dawn."}, {text: "Once this property is used, it can't be used again until the next dawn."}]});
  const {definition, ruleElements} = srdItem("iron-bands-throw").system;
  assert.deepEqual([costs("iron-bands-throw"), definition.targeting.maxSize, ruleElements[0].data.recovery], [["action", "iron-bands"], "huge", "longRest"]);
});

test("a bonus on some of a skill's checks is the roller's to claim (onlyWhen)", () => {
  const read = text => situationalCheckRules(text, "thing").map(({type, data}) => [type, data.domains[0], data.value ?? data.mode, data.onlyWhen]);
  assertReads(read, {none: [], reads: [
    {text: "you gain a +5 bonus to Strength (Athletics) checks made to climb or swim.", expected: [["Modifier", "check.athletics", 5, "to climb or swim"]]},
    {text: "you have Advantage on Wisdom (Perception) checks that rely on sight.", expected: [["RollMode", "check.perception", "advantage", "relying on sight"]]},
    {text: "you have Advantage on Strength (Athletics) checks to climb.", expected: [["RollMode", "check.athletics", "advantage", "to climb"]]}],
  misses: [{text: "you have Advantage on Dexterity (Stealth) checks."}, {text: "you have Disadvantage on Wisdom (Perception) checks that rely on sight."}]});
  const athletics = srdItem("gloves-of-swimming-and-climbing").system.ruleElements.filter(rule => rule.data.domains?.includes("check.athletics"));
  assert.deepEqual(athletics.map(rule => [rule.data.value, rule.data.onlyWhen]), [[5, "to climb or swim"]], "never on every Athletics check");
  for ( const [prefix, onlyWhen] of [["eyes-of-the-eagle", "relying on sight"], ["robe-of-eyes", "relying on sight"], ["belt-of-dwarvenkind", "to interact with dwarves and duergar"]] ) {
    assert.ok(srdItem(prefix).system.ruleElements.some(rule => rule.data.onlyWhen === onlyWhen), prefix);
  }
  assert.equal(srdItem("potion-of-climbing").system.definition.effects[0].ruleElements[1].data.onlyWhen, "to climb");
});

test("Elven Chain trains its wearer and is made of Chain Mail or a Chain Shirt only", () => {
  const read = text => namedBases({system: {description: {value: `<p>${text}</p>`}}});
  assertReads(read, {reads: [{text: "Armor (@UUID[Compendium.x.Item.a]{Chain Mail} or @UUID[Compendium.x.Item.b]{Chain Shirt}), Rare", expected: ["chain-mail", "chain-shirt"]}],
    misses: [{text: "Weapon (Any Melee Weapon), Rare"}, {text: "Armor (Any Medium or Heavy, Except Hide Armor), Uncommon"}, {text: "Wondrous Item, Rare (Requires Attunement)"}]});
  const {configuration, enchant} = srdItem("elven-chain-dmgElvenChain000").system.definition;
  assert.deepEqual([configuration[0].optionsFrom.bases, enchant.effects[0].trained], [["chain-mail", "chain-shirt"], true]);
  assert.equal(srdItem("elven-chain-129igeximv1lj000").flags.wildpath.trained, true);
  const weapon = prefix => srdItem(prefix).system.definition.configuration[0].optionsFrom;
  assert.deepEqual([weapon("hammer-of-thunderbolts").bases, weapon("flame-tongue"), weapon("oil-of-sharpness-apply-oil-to-weapon").melee],
    [["maul", "warhammer"], {type: "gear", kinds: ["weapon"], melee: true}, true]);
});

const CHAIN = "As a Utilize action, you can wrap a Chain around an unwilling creature within 5 feet of yourself that has the &amp;Reference[Grappled] or &amp;Reference[Incapacitated] condition "
  + "if you succeed on a DC 13 Strength (Athletics) check. If the creature's legs are bound, the creature has the &amp;Reference[Restrained] condition until it escapes. "
  + "Escaping the Chain requires the creature to make a successful DC 18 Dexterity (Acrobatics) check as an action. Bursting the Chain requires a successful DC 20 Strength (Athletics) check as an action.";
test("what binds a creature by hand: whom it takes, and its ways out", () => {
  const read = text => bindingOf({name: "Chain", system: {description: {value: text}}});
  assertReads(read, {reads: [{text: CHAIN, expected: {conditions: ["grappled", "incapacitated"], sizes: null, check: true, restrained: true,
    ways: [{skill: "acrobatics", dc: 18}, {skill: "athletics", dc: 20}], again: null, destroys: false}}],
  misses: [{text: "You can bind a creature that has the Grappled condition."}, {text: "Escaping the Pit requires a successful DC 10 Strength (Athletics) check as an action."}]});
  const check = (_id, name, skill, dc) => activity("check", {_id: _id.padEnd(16, "0"), name, check: {associated: [skill], dc: {formula: String(dc), calculation: ""}}});
  const {items} = convertItem(item(CHAIN, {name: "Chain", kind: "", uses: {max: ""}, activities: [check("wrap", "Wrap", "ath", 13), check("escape", "Escape Check", "acr", 18), check("burst", "Burst", "ath", 20)]}));
  assert.equal(items.length, 1, "its user makes no check for the bound creature");
  valid(items[0].system.definition);
});

test("Chain, Rope, Manacles and Dimensional Shackles bind one creature that fits, which escapes by the common Escape", () => {
  const target = (statuses, size) => ({actor: {statuses: new Set(statuses), system: {details: {size}}}});
  const bind = prefix => { const {definition} = srdItem(prefix).system; valid(definition); return definition; };
  for ( const [prefix, conditionId, dcs] of [["chain-wrap", "restrained", {acrobatics: 18, athletics: 20}], ["rope-bind", "restrained", {acrobatics: 15, athletics: 20}],
    ["manacles-bind", undefined, {"sleight-of-hand": 20, athletics: 25}], ["dimensional-shackles-place", undefined, {athletics: 30}]] ) {
    const {targeting, effects: [row]} = bind(prefix);
    assert.deepEqual([ineligibleTarget(targeting.eligible, target([], "medium"), null), ineligibleTarget(targeting.eligible, target(["stunned"], "medium"), null)], [true, false], prefix);
    const {escapeDC, escapeSkills, escapeSkillDCs} = row.metadata;
    assert.deepEqual(Object.fromEntries(escapeSkills.map(skill => [skill, escapeSkillDCs?.[skill] ?? escapeDC])), dcs, prefix);
    if ( conditionId ) assert.equal(row.conditionId, conditionId, prefix);
  }
  const {eligible} = bind("manacles-bind").targeting;
  assert.equal(JSON.stringify(eligible).includes('"small","medium"]'), true, "Small or Medium");
  assert.deepEqual(bind("manacles-bind").costs.allOf, [{capability: "action", amount: 1}], "not used up");
  const shackled = bind("dimensional-shackles-place").effects[0];
  assert.deepEqual([shackled.metadata.escapeItem, shackled.metadata.escapeAdds.escape.effects[0].duration], ["destroy", {value: 30, units: "days"}]);
  assert.deepEqual(bind("dimensional-shackles-release").ends, {statuses: [bind("dimensional-shackles-place").id], fromSource: true});
  assert.deepEqual(costs("dimensional-shackles-release"), ["action"]);
  assert.deepEqual(costs("rope-of-entanglement-release"), ["bonus-action"]);
});

test("a Release ends only its own Item's hold, and reaches only a creature with that hold", async () => {
  const holds = {rope: "rope-of-entanglement-entangle", bands: "iron-bands-throw", shackles: "dimensional-shackles-place", chain: "chain-wrap"};
  const effects = Object.entries(holds).map(([id, prefix]) => {
    const {id: actionDefinitionId, effects: [row]} = srdItem(prefix).system.definition;
    return {id, name: id, statuses: new Set([row.conditionId ?? row.slug]), flags: {wildpath: {conditionEffect: {sourceRef: "Actor.fighter", metadata: {actionDefinitionId}}}}};
  });
  const fighter = {uuid: "Actor.fighter", id: "fighter"};
  for ( const [hold, prefix] of [["rope", "rope-of-entanglement-release"], ["bands", "iron-bands-release"], ["shackles", "dimensional-shackles-release"]] ) {
    const ended = [];
    const ogre = {id: "ogre", uuid: "Actor.ogre", name: "Ogre", effects, deleteEmbeddedDocuments: async (_type, ids) => ended.push(...ids)};
    const parent = {tokens: {get: () => ({id: "ogre", name: "Ogre", hidden: true, actor: ogre})}};
    const {definition} = srdItem(prefix).system;
    await endEffectsOnTargets({options: {}, state: {actionDefinition: definition, source: {tokenRef: "fighter"}, targets: [{tokenId: "ogre"}]}},
      {fromUuid: async () => ({parent, actor: fighter}), game: {scenes: []}});
    assert.deepEqual(ended, [hold], prefix);
    const reached = held => markedBy({effects: effects.filter(effect => held(effect.id))}, fighter, definition.targeting.sourceCondition, {scenes: []});
    assert.deepEqual([reached(id => id === hold), reached(id => id !== hold)], [true, false], `${prefix}: its own hold only`);
  }
});

test("Escape rolls the skill with the best chance when each has its own DC (a Chain burst by Athletics DC 20)", () => {
  const {metadata} = srdItem("chain-wrap").system.definition.effects[0];
  const check = (might, agility) => commonAction({uuid: "Actor.held", items: [], effects: [{id: "chain", system: {type: "restrained"}, flags: {wildpath: {conditionEffect: {metadata}}}}],
    system: {abilities: {might: {value: might}, agility: {value: agility}}, skills: {}, details: {level: 1}}}, "escape").system.definition.check;
  assert.deepEqual([check(12, 10).skill, check(12, 10).dc.value], ["acrobatics", 18], "+1 against 20 is worse than +0 against 18");
  assert.deepEqual([check(18, 10).skill, check(18, 10).dc.value], ["athletics", 20]);
});
