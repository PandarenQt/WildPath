import {test} from "node:test";
import assert from "node:assert/strict";
import {PREDICATE_CODES, evaluatePredicate} from "../module/helpers/predicates.mjs";

test("shared Predicate evaluator handles tags, equality, one-of, and negation", () => {
  const context = {
    tags: ["weapon-attack", "melee"],
    target: {disposition: "enemy"},
    actor: {type: "character"}
  };

  const result = evaluatePredicate({
    all: [
      {tagsAll: ["weapon-attack"]},
      {equals: {path: "target.disposition", value: "enemy"}},
      {oneOf: {path: "actor.type", values: ["character", "npc"]}},
      {not: {tagsAny: ["spell"]}}
    ]
  }, context);

  assert.equal(result.ok, true);
  assert.equal(result.code, PREDICATE_CODES.OK);
});

test("shared Predicate evaluator rejects arbitrary functions and unknown keys", () => {
  const functionResult = evaluatePredicate(() => true, {});
  const unknownResult = evaluatePredicate({script: "return true"}, {});

  assert.equal(functionResult.ok, false);
  assert.equal(functionResult.code, PREDICATE_CODES.INVALID);
  assert.equal(unknownResult.ok, false);
  assert.equal(unknownResult.code, PREDICATE_CODES.INVALID);
});


test("pool predicates: empty, and below its maximum, by id; a pool the creature lacks is neither", () => {
  const actor = {system: {pools: [{id: "rage", value: 1, max: 3}, {id: "persistent-rage", value: 0, max: 1}]}};
  assert.equal(evaluatePredicate({poolBelowMax: "rage"}, {actor}).ok, true);
  assert.equal(evaluatePredicate({poolEmpty: "persistent-rage"}, {actor}).ok, true);
  assert.equal(evaluatePredicate({poolEmpty: "rage"}, {actor}).ok, false);
  assert.equal(evaluatePredicate({poolBelowMax: "missing"}, {actor}).ok, false);
  assert.equal(evaluatePredicate({poolBelowMax: "rage"}, {actorSystem: {pools: [{id: "rage", value: 3, max: 3}]}}).ok, false);
});

test("poolLeft: some of the pool left; a pool the creature lacks (a rolled start not yet rolled) has none", () => {
  const actor = {system: {pools: [{id: "ruby", value: 2, max: 20}, {id: "opal", value: 0, max: 40}]}};
  assert.equal(evaluatePredicate({poolLeft: "ruby"}, {actor}).ok, true);
  assert.equal(evaluatePredicate({poolLeft: "opal"}, {actor}).ok, false);
  assert.equal(evaluatePredicate({poolLeft: "diamond"}, {actor}).ok, false);
  assert.equal(evaluatePredicate({not: {poolEmpty: "diamond"}}, {actor}).ok, true, "why not-empty is no gate for it");
});

test("bloodied: half its Hit Points or fewer", () => {
  const actor = value => ({system: {resources: {health: {value, max: 40}}}});
  assert.equal(evaluatePredicate({bloodied: true}, {actor: actor(20)}).ok, true);
  assert.equal(evaluatePredicate({bloodied: true}, {actor: actor(21)}).ok, false);
  assert.equal(evaluatePredicate({bloodied: false}, {actor: actor(40)}).ok, true);
});

test("wearing: what its creature has equipped (Unarmored Defense and Martial Arts without armor or a Shield)", async () => {
  const fs = await import("node:fs");
  const actor = gear => ({items: gear.map(([armor, active=true]) => ({type: "gear", system: {armor, active}}))});
  const unarmored = {wearing: {armor: false, shield: false}};
  assert.deepEqual([[], [["light"]], [["shield"]], [["heavy", false]], [[""]]].map(gear => evaluatePredicate(unarmored, {actor: actor(gear)}).ok),
    [true, false, false, true, true], "an unequipped Plate or a plain item doesn't count");
  assert.deepEqual([evaluatePredicate({wearing: {heavy: false}}, {actor: actor([["medium"]])}).ok,
    evaluatePredicate({wearing: {heavy: false}}, {actor: actor([["heavy"]])}).ok], [true, false], "Fast Movement: no Heavy armor");
  assert.deepEqual([[["medium"]], [["light"]], [["heavy"]], [["medium", false]], [["medium"], ["shield"]]]
    .map(gear => evaluatePredicate({wearing: {medium: true}}, {actor: actor(gear)}).ok), [true, false, false, false, true],
  "Medium Armor Master: equipped Medium armor only");
  assert.deepEqual([[["light"]], [["medium"]]].map(gear => evaluatePredicate({wearing: {light: true}}, {actor: actor(gear)}).ok), [true, false]);
  assert.equal(evaluatePredicate(unarmored, {tags: ["melee"]}).ok, true, "no creature to read: it holds");
  const rules = name => JSON.parse(fs.readFileSync(`packs/_source/srd-items/${name}.json`, "utf8")).system.ruleElements;
  const [monk] = rules("unarmored-defense-phbmnkUnarmoredD");
  const [barbarian] = rules("unarmored-defense-phbbrbUnarmoredD");
  assert.deepEqual([evaluatePredicate(monk.predicate, {actor: actor([["shield"]])}).ok, evaluatePredicate(barbarian.predicate,
    {actor: actor([["shield"]])}).ok], [false, true], "a monk's Unarmored Defense needs no Shield; a barbarian's allows one");
});

test("Rage is entered only while not wearing Heavy armor (its requires)", async () => {
  const fs = await import("node:fs");
  const {requires} = JSON.parse(fs.readFileSync("packs/_source/srd-items/rage-phbbrbRage000000.json", "utf8")).system.definition;
  const actor = armor => ({items: [{type: "gear", system: {armor, active: true}}]});
  assert.deepEqual([evaluatePredicate(requires, {actor: actor("medium")}).ok, evaluatePredicate(requires, {actor: actor("heavy")}).ok], [true, false]);
});

test("hasFeature: its creature has an active feature by identifier (an Assassin's Steady Aim keeps its Speed)", () => {
  const actor = (identifier, active=true) => ({items: [{type: "feature", system: {active}, flags: {wildpath: {source: {identifier}}}}]});
  const notAssassin = {not: {hasFeature: "infiltration-expertise"}};
  assert.deepEqual([evaluatePredicate(notAssassin, {actor: actor("infiltration-expertise")}).ok,
    evaluatePredicate(notAssassin, {actor: actor("infiltration-expertise", false)}).ok, evaluatePredicate(notAssassin, {actor: actor("cunning-action")}).ok],
  [false, true, true]);
});

test("hasFeature: <identifier>:<choice> while that is the choice its Items were granted by (Nature's Ward follows the land)", async () => {
  const fs = await import("node:fs");
  const {ruleElements} = JSON.parse(fs.readFileSync("packs/_source/srd-items/nature-s-ward-phbdrdNaturesWar.json", "utf8")).system;
  const druid = land => ({items: [{type: "feature", system: {active: true}, flags: {wildpath: {source: {identifier: "circle-of-the-land-spells"},
    ...(land ? {grantChoice: {land}} : {})}}}]});
  const resists = land => ruleElements.filter(rule => (rule.type === "GrantResistance") && evaluatePredicate(rule.predicate, {actor: druid(land)}).ok)
    .flatMap(rule => rule.data.damageTypes);
  assert.deepEqual([resists("arid-land"), resists("polar-land"), resists("temperate-land"), resists("tropical-land"), resists(null)],
    [["fire"], ["cold"], ["lightning"], ["poison"], []]);
  // Nature's Sanctuary's allies read the same of the druid that made it.
  const {effects} = JSON.parse(fs.readFileSync("packs/_source/srd-items/nature-s-sanctuary-spectral-trees-and-vines-phbdrdNaturesSan.json", "utf8"))
    .system.definition.area.persistence.triggers[0].action;
  assert.deepEqual(effects.map(effect => effect.conditionId ?? effect.ruleElements.filter(rule => evaluatePredicate(rule.predicate,
    {related: {giver: druid("polar-land")}}).ok).map(rule => rule.data.damageTypes)), ["coverHalf", [["cold"]]]);
});

test("hasFeature: an Item that needs attunement counts only when attuned, as a reaction's whileFeature", () => {
  const actor = attunement => ({items: [{type: "equipment", system: {active: true, attunement},
    flags: {wildpath: {source: {identifier: "belt-of-giant-strength"}}}}]});
  const wearing = {hasFeature: "belt-of-giant-strength"};
  assert.deepEqual(["attuned", "required", undefined].map(attunement => evaluatePredicate(wearing, {actor: actor(attunement)}).ok),
    [true, false, true]);
});

test("oneOf compares two things the context holds: a value among the list at valuesPath (an aura's bearer among the attacker's allies)", () => {
  const wolf = {oneOf: {path: "source.bearerTokenId", valuesPath: "attack.attackerAllies"}};
  assert.equal(evaluatePredicate(wolf, {source: {bearerTokenId: "barbarian"}, attack: {attackerAllies: ["barbarian", "cleric"]}}).ok, true);
  assert.equal(evaluatePredicate(wolf, {source: {bearerTokenId: "barbarian"}, attack: {attackerAllies: ["cleric"]}}).ok, false,
    "the barbarian's own attack: it is not its own ally");
  assert.equal(evaluatePredicate(wolf, {source: {bearerTokenId: "barbarian"}}).code, PREDICATE_CODES.FAILED, "no list: it does not hold");
  assert.equal(evaluatePredicate({oneOf: {path: "x"}}, {}).code, PREDICATE_CODES.INVALID, "neither values nor valuesPath");
  assert.equal(evaluatePredicate({oneOf: {path: "x", valuesPath: ""}}, {}).code, PREDICATE_CODES.INVALID);
});
