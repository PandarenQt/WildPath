import {test} from "node:test";
import assert from "node:assert/strict";
import "./fixtures/foundry-actor-globals.mjs";

// Gap cluster p-reveal-defenses: a `Reveal` of `damage` (a creature's Immunities, Resistances and Vulnerabilities), shown on
// the action bar; `toBearer: true` for what a creature's own feature lets it know of others (Hunter's Lore, on a creature
// its own Hunter's Mark marks); the converter reads for both (Know Your Enemy's Bonus Action, Hunter's Lore). Synthetic
// documents in dnd5e's shape; the wording is this project's own. Only the globals needed to import the real Actor class.
globalThis.ActiveEffect = class { get isSuppressed() { return false; } };
const {default: WildPathActor, invalidateRules} = await import("../module/documents/actor.mjs");
const {collectRuleElementContributions} = await import("../module/helpers/rule-elements.mjs");
const {revealedTo} = await import("../module/helpers/effect-sources.mjs");
const {creatureDefenses, foundryKnownDefenses} = await import("../module/resolvers/foundry-multiplayer-runtime.mjs");
const {defenseParts, knownDefensesLines} = await import("../module/helpers/action-bar-context.mjs");
const {convertItem, knowsDefenses} = await import("../scripts/content/dnd5e-to-wildpath.mjs");
const {validateActionDefinition} = await import("../module/helpers/action-definitions.mjs");
const {assertReads} = await import("./fixtures/converter-reads.mjs");

const LORE = {schemaVersion: 1, id: "quarry-lore-reveal", type: "Reveal", predicate: {equals: {path: "reveal.fromBearer.hunters-mark",
  value: true}}, data: {details: ["damage"], toBearer: true}};

test("Reveal: damage and defenses details, toBearer giving what its bearer knows; anything else is refused", () => {
  const contributions = data => collectRuleElementContributions({ruleElements: [{schemaVersion: 1, id: "r", type: "Reveal", data}]});
  assert.deepEqual(contributions({details: ["damage"]}).contributions.reveals, ["damage"]);
  assert.deepEqual(contributions({}).contributions.reveals, ["defenses"], "defenses by default, as packs carry it");
  const known = contributions({details: ["damage", "defenses"], toBearer: true}).contributions;
  assert.deepEqual([known.knows, known.reveals], [["damage", "defenses"], []], "toBearer: known, not revealed");
  for ( const data of [{details: ["hit-points"]}, {details: []}, {details: ["damage"], toBearer: "yes"}] ) {
    assert.equal(contributions(data).ok, false, JSON.stringify(data));
  }
});

test("a defense against some sources only is told as that, not as all damage", () => {
  const actor = {getDamageProfile: () => ({immunities: [{from: ["fall"]}], resistances: [{damageTypes: ["fire"]}, {notFrom: ["magical"], damageTypes: ["cold"]}]})};
  const defenses = creatureDefenses(actor);
  assert.deepEqual([defenses.immunities, defenses.resistances, defenses.some], [[], [["fire"]], {immunities: [[]], resistances: [["cold"]]}]);
  const format = (key, data) => `${key.split(".").at(-1)}(${data.types ?? data.list ?? ""})`;
  assert.deepEqual(defenseParts(defenses, {damage: type => type, condition: id => id, format}), ["Immune(Some(All()))", "Resistant(fire, Some(cold))"]);
  assert.deepEqual(defenseParts({conditions: [], resistances: [], vulnerabilities: [], immunities: [["fire", "poison"], ["poison"], []]},
    {damage: type => type, condition: id => id, format}), ["Immune(fire, poison, All())"], "a type two rules give is named once");
});

/** A creature with `features` (rules on one active feature) and `effects`. */
function creature(id, {features=[], effects=[], system={}}={}) {
  const actor = Object.assign(Object.create(WildPathActor.prototype), {id, uuid: `Actor.${id}`, name: id, effects, flags: {},
    statuses: new Set(), system, items: features.length ? [{id: `${id}-feature`, uuid: `Actor.${id}.Item.f`, type: "feature", name: "Lore",
      flags: {}, system: {active: true, ruleElements: features}}] : []});
  actor.allApplicableEffects = () => actor.effects;
  return actor;
}
const markFrom = (giver, status="hunters-mark", rules=[]) => ({id: `${status}-${giver.id}`, disabled: false, statuses: new Set([status]),
  flags: {wildpath: {conditionEffect: {sourceRef: `actor:${giver.id}`}}}, system: {ruleElements: rules}});

test("a toBearer Reveal tells its bearer the details of a creature its predicate holds for: its own mark, not another's", () => {
  const ranger = creature("ranger", {features: [LORE]});
  const other = creature("other");
  const game = {actors: [ranger, other], scenes: []};
  globalThis.game = game;
  const ogre = creature("ogre", {effects: [markFrom(other)]});
  assert.deepEqual(ranger.knownDetailsOf(ogre), [], "another caster's mark");
  assert.equal(revealedTo(ogre, ranger, "damage", game), false);
  ogre.effects.push(markFrom(ranger));
  // Kept until the rules change (the mark's effect prepares the ogre again), as the action bar asks it per Action.
  assert.deepEqual(ranger.knownDetailsOf(ogre), [], "kept until a creature is prepared");
  invalidateRules();
  assert.deepEqual(ranger.knownDetailsOf(ogre), ["damage"], "its own mark");
  assert.equal(revealedTo(ogre, ranger, "damage", game), true);
  assert.equal(revealedTo(ogre, ranger, "defenses", game), false, "only the detail it names");
  assert.equal(revealedTo(ogre, other, "damage", game), false, "the other caster has no such feature");
  // The old direction still holds: an effect the viewer gave carrying a plain Reveal, read off the target.
  const sized = creature("sized", {effects: [markFrom(other, "sized-up", [{schemaVersion: 1, id: "s", type: "Reveal", data: {details: ["damage"]}}])]});
  assert.equal(revealedTo(sized, other, "damage", game), true);
  // A plain Reveal on the viewer's own effect reveals the viewer, not what it knows of others.
  const marked = creature("marked", {effects: [markFrom(other, "sized-up", [{schemaVersion: 1, id: "s", type: "Reveal", data: {details: ["damage"]}}])]});
  assert.deepEqual(marked.knownDetailsOf(ogre), []);
});

test("the known defenses of each target: the GM always, a player only through a Reveal of damage; the bar's lines in words", () => {
  const viewer = {id: "viewer", uuid: "Actor.viewer", knownDetailsOf: other => (other.id === "goblin" ? ["damage"] : [])};
  const profile = {immunities: [{damageTypes: ["poison"]}], resistances: [{damageTypes: ["fire", "cold"]}, {damageTypes: []}], vulnerabilities: []};
  const goblin = {id: "goblin", uuid: "Actor.goblin", effects: [], getDamageProfile: () => profile, getConditionImmunities: by => (by === viewer ? ["poisoned", "charmed"] : ["poisoned"])};
  const wolf = {id: "wolf", uuid: "Actor.wolf", effects: [], getDamageProfile: () => null, getConditionImmunities: () => []};
  const tokens = [{id: "g", name: "Goblin", actor: goblin}, {id: "w", name: "Wolf", actor: wolf}];
  const game = {actors: [], scenes: []};
  const known = user => foundryKnownDefenses({actor: viewer, targetTokens: tokens, user, game});
  assert.deepEqual(known({isGM: false}), [{tokenId: "g", name: "Goblin", immunities: [["poison"]], resistances: [["fire", "cold"], []],
    vulnerabilities: [], conditions: ["poisoned", "charmed"]}], "the revealed target only, with an immunity to the viewer's own conditions");
  assert.deepEqual(known({isGM: true}).map(entry => entry.name), ["Goblin", "Wolf"]);
  const format = (key, data) => `${key.split(".").pop()}(${Object.values(data).join("|")})`;
  assert.deepEqual(knownDefensesLines(known({isGM: true}), {damage: type => type.toUpperCase(), condition: id => `[${id}]`, format}), [
    "Line(Goblin|Immune(POISON, [poisoned], [charmed]); Resistant(FIRE, COLD, All()))", "None(Wolf|)"]);
  // A target the GM hid, or one out of the player's sight, stays targeted in Foundry: the player is told nothing of it.
  for ( const unseen of [{hidden: true}, {object: {visible: false}}] ) {
    const only = foundryKnownDefenses({actor: viewer, targetTokens: [{...tokens[0], ...unseen}], user: {isGM: false}, game});
    assert.deepEqual(only, [], JSON.stringify(unseen));
    assert.equal(foundryKnownDefenses({actor: viewer, targetTokens: [{...tokens[0], ...unseen}], user: {isGM: true}, game}).length, 1);
  }
});

test("knowsDefenses: knowing a creature's Immunities, Resistances and Vulnerabilities, and the mark it must bear", () => {
  assertReads(knowsDefenses, {reads: [
    {name: "an Action's target", text: "Pick a creature within 30 feet of you. You know whether that creature has any Immunities, Resistances, or Vulnerabilities.",
      expected: {marked: null}},
    {name: "a mark", text: "While a creature is marked by your Quarry Sign, you know whether that creature has any Immunities, Resistances, or Vulnerabilities.",
      expected: {marked: "quarry-sign"}},
    {name: "an apostrophe", text: "While a creature is marked by your Hunter's Mark, you know whether the creature has any Immunities, Resistances or Vulnerabilities.",
      expected: {marked: "hunters-mark"}}
  ], misses: [
    {name: "immunities only", text: "You know whether that creature has any Immunities."},
    {name: "gaining them", text: "You have Resistances, Immunities, or Vulnerabilities to the damage types of your choice."}
  ]});
});

const SRD = {license: "CC-BY-4.0", rules: "2024", book: ""};
const activity = (id, type, activation, extra={}) => ({_id: id, type, sort: 0, activation: {type: activation, override: false},
  range: {units: "self", override: false}, target: {override: false, template: {}, affects: {}}, effects: [], consumption: {targets: []},
  duration: {units: "inst"}, ...extra});
const READ_FOE = "<p>As a Bonus Action, pick a creature you can see within 30 feet of you. You know whether that creature has any"
  + " Immunities, Resistances, or Vulnerabilities, and what they are.</p>";
const readFoe = (text, range={units: "ft", value: "30", override: false}) => ({_id: "testReadFoe00001", name: "Read the Foe",
  type: "feat", system: {source: SRD, identifier: "read-the-foe", description: {value: text}, activities: {
    u: activity("actReadFoe000001", "utility", "bonus", {range})}}});
const byHand = item => (item.flags.wildpath.conversion?.notes ?? []).some(note => /^not automated \(utility[,)]/u.test(note));

test("a utility telling what a creature resists targets one creature in its range and gives it an effect revealing that", () => {
  const [item] = convertItem(readFoe(READ_FOE)).items;
  const {definition} = item.system;
  assert.deepEqual([definition.range, definition.targeting], [{type: "ranged", normal: {value: 30, unit: "ft"}},
    {type: "single", required: true, count: 1}]);
  assert.deepEqual(definition.effects.map(effect => [effect.slug, effect.ruleElements]), [["read-the-foe",
    [{schemaVersion: 1, id: "read-the-foe-reveal", type: "Reveal", data: {details: ["damage"]}}]]]);
  assert.equal(validateActionDefinition(definition).ok, true);
  assert.equal(byHand(item), false);
  // Without the wording, or on itself, it stays by hand.
  for ( const other of [readFoe(READ_FOE.replace("Vulnerabilities", "Weaknesses")), readFoe(READ_FOE, {units: "self", override: false})] ) {
    const [kept] = convertItem(other).items;
    assert.equal(kept.system.definition.effects, undefined);
    assert.equal(byHand(kept), true);
  }
});

test("a passive trait knowing what a creature its own mark marks resists is a toBearer Reveal on that mark", () => {
  const lore = text => ({_id: "testQuarryLore01", name: "Quarry Lore", type: "feat", system: {source: SRD, identifier: "quarry-lore",
    description: {value: text}, activities: {}}});
  const [item] = convertItem(lore("<p>While a creature is marked by your <em>Hunter's Mark</em>, you know whether that creature has"
    + " any Immunities, Resistances, or Vulnerabilities.</p>")).items;
  assert.deepEqual(item.system.ruleElements, [LORE]);
  assert.equal(collectRuleElementContributions({ruleElements: item.system.ruleElements}).ok, true);
  const [plain] = convertItem(lore("<p>While a creature is marked by your <em>Hunter's Mark</em>, you know where it is.</p>")).items;
  assert.deepEqual(plain.system.ruleElements, []);
});
