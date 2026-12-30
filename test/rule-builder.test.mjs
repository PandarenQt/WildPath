import {test} from "node:test";
import assert from "node:assert/strict";
import {WILDPATH} from "../module/config.mjs";
import {ROLL_OUTCOMES, addRule, defaultRule, removeRule, ruleDomains, ruleGaps, ruleIssues, rowsToRules, rulesToRows, standingRules} from "../module/helpers/rule-builder.mjs";
import {collectRuleElementContributions} from "../module/helpers/rule-elements.mjs";
import {readPack} from "../scripts/content/packs.mjs";

const abilities = Object.keys(WILDPATH.ABILITIES);
const form = rows => Object.fromEntries(rows.map((row, index) => [index, {...row, rules: row.rules.length ? form(row.rules) : undefined}]));

/** Submit the rows of `rules` with `changes` (index → fields) applied. */
function submit(rules, changes) {
  const rows = form(rulesToRows(rules, {abilities}));
  for ( const [index, fields] of Object.entries(changes) ) Object.assign(rows[index], fields);
  return rowsToRules(rows, rules, {abilities});
}

test("an unchanged form gives back every condition's rules exactly", () => {
  for ( const [id, condition] of Object.entries(WILDPATH.CONDITIONS) ) {
    const rules = condition.ruleElements ?? [];
    const result = rowsToRules(form(rulesToRows(rules, {abilities})), rules, {abilities});
    assert.equal(result.changed, false, id);
    assert.equal(result.ruleElements, rules, id);
  }
});

test("the release examples are rows: Rage damage, a once-per-turn rider, an AC aura and Spirit Points", () => {
  let rules = addRule([], "bonus");
  rules = submit(rules, {0: {appliesTo: "damage.melee", amount: "2", while: "raging"}}).ruleElements;
  assert.deepEqual(rules[0], {schemaVersion: 1, id: "rule-1", type: "Modifier", predicate: {hasCondition: "raging"},
    data: {domains: ["damage.melee"], value: 2, modifierType: "untyped"}});

  rules = addRule(rules, "extraDamage");
  assert.deepEqual(rules[1].data, {domains: ["damage.melee"], expression: {type: "dice", number: 1, faces: 6}, damageType: "fire", once: "turn"});

  rules = addRule(rules, "aura");
  assert.deepEqual(rules[2].data, {radius: 10, affects: "allies", ruleElements: [{schemaVersion: 1, id: "rule-3-1", type: "Modifier",
    data: {domains: ["defense.ac"], value: 1, modifierType: "untyped"}}]});

  rules = addRule(rules, "resource");
  rules = submit(rules, {3: {resourceId: "spirit-points", resourceLabel: "Spirit Points", maximum: "2 * prof", recovery: "longRest"}}).ruleElements;
  assert.deepEqual(rules[3].data, {resourceId: "spirit-points", label: "Spirit Points", recovery: "longRest",
    maximum: {type: "multiply", terms: [{type: "constant", value: 2}, {type: "proficiency-bonus"}]}});

  assert.deepEqual(ruleIssues(rules), []);
  const raging = collectRuleElementContributions({ruleElements: rules, context: {conditions: ["raging"], actorSystem: {attributes: {prof: 2}}}});
  assert.equal(raging.contributions.modifiers.find(modifier => modifier.id === "rule-1").value, 2);
  assert.equal(raging.contributions.auras.length, 1);
  assert.equal(raging.contributions.extraDamage[0].once, "turn");
});

test("an extra damage row's Less damage switch makes it a penalty (Reduce), and back", () => {
  const less = submit([defaultRule("extraDamage", "a")], {0: {lessDamage: true, oncePerTurn: false}}).ruleElements;
  assert.equal(less[0].data.subtract, true);
  assert.equal(rulesToRows(less)[0].lessDamage, true);
  assert.deepEqual(ruleGaps(less), [], "the rows can rebuild it");
  assert.equal("subtract" in submit(less, {0: {lessDamage: false}}).ruleElements[0].data, false);
});

test("a less-damage row's At least is the rule's minimum, and none when cleared", () => {
  const less = submit([defaultRule("extraDamage", "a")], {0: {lessDamage: true}}).ruleElements;
  const floored = submit(less, {0: {damageMinimum: "1"}}).ruleElements;
  assert.equal(floored[0].data.minimum, 1);
  assert.equal(rulesToRows(floored)[0].damageMinimum, 1);
  assert.deepEqual(ruleGaps(floored), []);
  assert.equal(collectRuleElementContributions({ruleElements: floored}).contributions.extraDamage[0].minimum, 1);
  assert.equal("minimum" in submit(floored, {0: {damageMinimum: ""}}).ruleElements[0].data, false);
});

test("an extra damage row's Only on a d20 of at least is the rule's natural, validated, and none when cleared", () => {
  const gated = submit([defaultRule("extraDamage", "a")], {0: {naturalRoll: "19"}}).ruleElements;
  assert.equal(gated[0].data.natural, 19);
  assert.equal(rulesToRows(gated)[0].naturalRoll, 19);
  assert.deepEqual(ruleGaps(gated), [], "the rows can rebuild it");
  assert.equal(collectRuleElementContributions({ruleElements: gated}).contributions.extraDamage[0].natural, 19);
  assert.equal("natural" in submit(gated, {0: {naturalRoll: ""}}).ruleElements[0].data, false);
  // A bad entry is an error that keeps the gate: dropping it would deal the extra damage on every hit.
  for ( const naturalRoll of ["21", "0", "19.5", "x"] ) {
    const bad = submit(gated, {0: {naturalRoll}});
    assert.deepEqual(bad.errors.map(error => [error.field, error.key]), [["rules.0.naturalRoll", "D20Range"]], naturalRoll);
    assert.equal(bad.ruleElements[0].data.natural, 19, naturalRoll);
  }
  // Not a whole number from 1 to 20: the rule is invalid, so nothing counts.
  for ( const natural of [0, 21, "x", 19.5] ) {
    const rules = [{...gated[0], data: {...gated[0].data, natural}}];
    assert.deepEqual(collectRuleElementContributions({ruleElements: rules}).contributions.extraDamage, [], String(natural));
  }
  assert.equal("natural" in collectRuleElementContributions({ruleElements: [defaultRule("extraDamage", "b")]}).contributions.extraDamage[0], false);
});

test("a Can't use row forbids Actions by tag; any other Forbid predicate is Advanced's", () => {
  let rules = addRule([], "forbid");
  assert.deepEqual(rules[0].data, {actions: {tagsAny: ["spell"]}});
  rules = submit(rules, {0: {forbidTags: "spell:leveled, Attack"}}).ruleElements;
  assert.deepEqual(rules[0].data.actions, {tagsAny: ["spell:leveled", "attack"]});
  assert.equal(rulesToRows(rules)[0].forbidTags, "spell:leveled, attack");
  assert.deepEqual([ruleGaps(rules), ruleIssues(rules)], [[], []]);
  assert.deepEqual(submit(rules, {0: {forbidTags: " "}}).ruleElements[0].data.actions, {tagsAny: ["spell:leveled", "attack"]},
    "an empty list keeps what it forbids");
  const flee = [{schemaVersion: 1, id: "flee", type: "Forbid", data: {actions: {notTagsAny: ["id:common:dash"]}}}];
  assert.equal(rulesToRows(flee)[0].forbidReadOnly, true);
  assert.deepEqual(ruleGaps(flee), ["Forbid.actions"]);
  assert.equal(submit(flee, {0: {forbidTags: "spell"}}).ruleElements[0].data.actions.notTagsAny[0], "id:common:dash");
});

test("a changed field is written into the rule's data; what the row does not show survives", () => {
  const stored = [{id: "ward", type: "Modifier", label: "Ward", priority: 50, domains: ["defense.ac"], value: 1, metadata: {note: "kept"}}];
  const result = submit(stored, {0: {amount: "3"}});
  assert.deepEqual(result.ruleElements[0], {id: "ward", type: "Modifier", label: "Ward", priority: 50, metadata: {note: "kept"},
    domains: ["defense.ac"], data: {value: 3}}, "the root value no longer overrides the written one");
  const level = submit(stored, {0: {amount: "level / 2"}}).ruleElements[0];
  assert.deepEqual(level.data, {valueExpression: {type: "divide", numerator: {type: "character-level"}, denominator: {type: "constant", value: 2},
    round: "floor"}});
  assert.equal(submit(stored, {0: {appliesTo: "save.agility"}}).ruleElements[0].data.domains[0], "save.agility");
});

test("unreadable text is an error on its field, and nothing is written", () => {
  const stored = [defaultRule("bonus", "a"), defaultRule("extraDamage", "b")];
  const bad = submit(stored, {0: {amount: "1d4"}, 1: {formula: "1d6 + nope"}});
  assert.equal(bad.changed, false);
  assert.equal(bad.ruleElements, stored);
  assert.deepEqual(bad.errors.map(error => [error.field, error.key]), [["rules.0.amount", "DiceNotAllowed"], ["rules.1.formula", "UnknownWord"]]);
});

test("changing a row's kind gives a fresh valid rule; a lasting condition gate is kept", () => {
  const stored = [{...defaultRule("bonus", "a"), predicate: {hasCondition: "raging"}}];
  const resisted = submit(stored, {0: {kind: "resistance"}}).ruleElements[0];
  assert.deepEqual(resisted, {schemaVersion: 1, id: "a", type: "GrantResistance", data: {damageTypes: ["fire"]}, predicate: {hasCondition: "raging"}});
  const types = submit([resisted], {0: {damageTypes: "Bludgeoning, piercing,slashing"}}).ruleElements[0];
  assert.deepEqual(types.data.damageTypes, ["bludgeoning", "piercing", "slashing"]);
  const nonmagical = submit([resisted], {0: {from: "attack", notFrom: "magical"}}).ruleElements[0];
  assert.deepEqual(nonmagical.data, {damageTypes: ["fire"], from: ["attack"], notFrom: ["magical"]});
  assert.deepEqual(submit([nonmagical], {0: {notFrom: ""}}).ruleElements[0].data, {damageTypes: ["fire"], from: ["attack"]});
  assert.equal("predicate" in submit([resisted], {0: {while: ""}}).ruleElements[0], false);
  const immune = submit([defaultRule("conditionImmunity", "b")], {0: {conditions: "Charmed, frightened"}}).ruleElements[0];
  assert.deepEqual(immune, {schemaVersion: 1, id: "b", type: "ConditionImmunity", data: {conditions: ["charmed", "frightened"]}});
  assert.deepEqual(ruleIssues([immune]), []);
});

test("an aura's own rules are rows too, and can be added and removed by path", () => {
  let rules = [defaultRule("aura", "aura")];
  const rows = form(rulesToRows(rules, {abilities}));
  rows[0].radius = 30;
  rows[0].rules[0].amount = "2";
  rules = rowsToRules(rows, rules, {abilities}).ruleElements;
  assert.equal(rules[0].data.radius, 30);
  assert.equal(rules[0].data.ruleElements[0].data.value, 2);
  rules = addRule(rules, "rollMode", [0]);
  assert.deepEqual(rules[0].data.ruleElements.map(rule => rule.type), ["Modifier", "RollMode"]);
  assert.deepEqual(ruleIssues(rules), []);
  rules = removeRule(rules, 0, [0]);
  assert.deepEqual(rules[0].data.ruleElements.map(rule => rule.type), ["RollMode"]);
  assert.deepEqual(removeRule(rules, 0).length, 0);
});

test("rules a row cannot show stay read-only; their issues are named", () => {
  const trigger = {id: "t", type: "Trigger", data: {event: "turn.started"}};
  const custom = {id: "c", type: "Modifier", data: {domains: ["defense.ac", "save"], value: 1}};
  const rows = rulesToRows([trigger, custom], {abilities});
  assert.equal(rows[0].kind, "other");
  assert.deepEqual([rows[1].appliesTo, rows[1].appliesToText], ["", "defense.ac, save"]);
  const result = submit([trigger, custom], {1: {amount: "2"}});
  assert.deepEqual(result.ruleElements[0], trigger);
  assert.deepEqual(result.ruleElements[1].data.domains, ["defense.ac", "save"]);
  assert.deepEqual(ruleIssues([{id: "x", type: "Modifier", data: {value: 1}}]).map(issue => issue.index), [0]);
  assert.match(ruleIssues([{id: "y", type: "Nope"}])[0].text, /Unknown RuleElement type/);
});

test("resource rows set where a pool starts, emptying each turn, Recharge and a partial regain; named \"while\" conditions", () => {
  const breath = {id: "b", type: "GrantResource", data: {resourceId: "fire-breath", label: "Fire Breath", maximum: 1, recovery: "none", recharge: 5}};
  const pool = {id: "p", type: "GrantResource", data: {resourceId: "extra-attack", label: "Extra Attack", maximum: 1, current: 0,
    recovery: "none", emptiesAtTurnStart: true}};
  const wand = {id: "w", type: "GrantResource", data: {resourceId: "wand", label: "Wand", maximum: 7, recovery: "none",
    regain: {longRest: {type: "add", terms: [{type: "dice", number: 1, faces: 6}, {type: "constant", value: 1}]}}}};
  const magic = {id: "m", type: "RollMode", data: {domains: ["save"], mode: "advantage"}, predicate: {tagsAny: ["magical"]}};
  const rules = [breath, pool, wand, magic];
  assert.deepEqual(ruleGaps(rules, {abilities}), [], "the rows can rebuild all four");
  const rows = rulesToRows(rules, {abilities});
  assert.deepEqual([rows[0].recharge, rows[1].current, rows[1].emptiesAtTurnStart, rows[2].regainLong, rows[3].while],
    [5, "0", true, "1d6 + 1", "@magical"]);
  assert.equal(submit(rules, {}).changed, false);
  // A start of dice, rolled once when its pool is first stored (a Necklace of Fireballs' beads).
  const beads = submit([pool], {0: {current: "1d6 + 3"}}).ruleElements[0].data.current;
  assert.deepEqual(beads, {type: "add", terms: [{type: "dice", number: 1, faces: 6}, {type: "constant", value: 3}]});
  assert.equal(rulesToRows([{...pool, data: {...pool.data, current: beads}}], {abilities})[0].current, "1d6 + 3");
  assert.deepEqual(ruleGaps([{...pool, data: {...pool.data, current: beads}}], {abilities}), []);
  assert.equal(submit([pool], {0: {current: "2"}}).ruleElements[0].data.current, 2);
  const result = submit(rules, {0: {recharge: "6"}, 1: {emptiesAtTurnStart: false, current: ""}, 2: {regainShort: "1", regainLong: ""},
    3: {while: "@allyNearTarget"}});
  assert.equal(result.ruleElements[0].data.recharge, 6);
  assert.deepEqual([result.ruleElements[1].data.emptiesAtTurnStart, result.ruleElements[1].data.current], [undefined, undefined]);
  assert.deepEqual(result.ruleElements[2].data.regain, {shortRest: 1});
  assert.deepEqual(result.ruleElements[3].predicate, {equals: {path: "attack.allyNearTarget", value: true}});
  assert.deepEqual(ruleGaps([{id: "t", type: "Trigger", data: {}}, {id: "h", type: "GrantMovement", data: {mode: "fly", distance: 30, hover: true}},
    {id: "s", type: "RollMode", data: {domains: ["check.perception"], mode: "advantage"}},
    {id: "two", type: "RollMode", data: {domains: ["attack", "check"], mode: "advantage"}}], {abilities}),
  ["RollMode.domains", "Trigger"], "what the rows cannot rebuild is named (Hover is a speed row's checkbox; a skill is a domain)");
  assert.equal(rulesToRows([{id: "s", type: "Modifier", data: {domains: ["check.stealth"], value: 2}}], {abilities})[0].appliesTo, "check.stealth");
});

test("an amount regained on a rest makes the pool recover never, unless that rest is meant to fill it", () => {
  const wand = submit(addRule([], "resource"), {0: {maximum: "7", regainLong: "1d6 + 1"}}).ruleElements;
  assert.deepEqual([wand[0].data.recovery, wand[0].data.regain.longRest.type], ["none", "add"]);
  assert.deepEqual(ruleIssues(wand), []);
  // One use on a Short Rest, all on a Long Rest.
  const second = submit(addRule([], "resource"), {0: {maximum: "3", regainShort: "1"}}).ruleElements;
  assert.deepEqual([second[0].data.recovery, second[0].data.regain, ruleIssues(second)], ["longRest", {shortRest: 1}, []]);
  // Said outright, or stored so before: the amount is never read.
  const issue = rules => ruleIssues(rules).map(({key}) => key);
  assert.deepEqual(issue(submit(wand, {0: {recovery: "longRest"}}).ruleElements), ["WILDPATH.RULES.Unread.Regain"]);
  for ( const [recovery, rest] of [["shortRest", "shortRest"], ["shortRest", "longRest"], ["turn", "longRest"]] ) {
    assert.deepEqual(issue([{...wand[0], data: {...wand[0].data, recovery, regain: {[rest]: 1}}}]), ["WILDPATH.RULES.Unread.Regain"], `${recovery} ${rest}`);
  }
});

test("rules that do nothing on an Action are told apart from those its use reads, and are no mistake of the list", () => {
  const onAction = (kind, data={}) => {
    const rule = defaultRule(kind, "rule-1");
    const rules = [{...rule, data: {...rule.data, ...data}}];
    assert.deepEqual(ruleIssues(rules), [], kind);
    return standingRules(rules).length > 0;
  };
  for ( const kind of ["resistance", "sense", "speed", "armorClass", "aura", "forbid", "light", "proficiency", "testOffer", "reveal"] ) assert.equal(onAction(kind), true, kind);
  for ( const domain of ["defense.ac", "save", "resources.health.max"] ) assert.equal(onAction("bonus", {domains: [domain]}), true, domain);
  for ( const domain of ["attack", "damage.melee", "dc.spell", "reach"] ) assert.equal(onAction("bonus", {domains: [domain]}), false, domain);
  assert.equal(onAction("bonus", {domains: ["save", "attack"]}), false, "one of its rolls is the Action's");
  for ( const kind of ["resource", "trigger", "extraDamage", "rollMode", "rollOutcome"] ) assert.equal(onAction(kind), false, kind);
});

test("no compendium Action has a rule that does nothing on it", () => {
  const actions = ["actions", "srd-items"].flatMap(pack => readPack("packs/_source", pack)).filter(item => item.type === "action");
  assert.ok(actions.length > 1000);
  assert.deepEqual(actions.filter(item => standingRules(item.system.ruleElements).length).map(item => item.name), []);
});

test("a boss's rules are rows: Advantage while Bloodied, a pool back each round, a bonus to its spell save DC", () => {
  const rules = [{id: "rage", type: "RollMode", data: {domains: ["attack"], mode: "advantage"}, predicate: {bloodied: true}},
    {id: "lair", type: "GrantResource", data: {resourceId: "lair-action", label: "Lair Action", maximum: 1, recovery: "none", refillsAtInitiative: 100}},
    {id: "wand", type: "Modifier", data: {domains: ["dc.spell"], value: 1}}];
  assert.deepEqual(ruleGaps(rules, {abilities}), []);
  const rows = rulesToRows(rules, {abilities});
  assert.deepEqual([rows[0].while, rows[1].refillsEachRound, rows[2].appliesTo], ["@bloodied", true, "dc.spell"]);
  assert.equal(submit(rules, Object.fromEntries(rows.map((row, index) => [index, row]))).changed, false);
  const off = submit(rules, {0: {while: ""}, 1: {refillsEachRound: false}}).ruleElements;
  assert.deepEqual([off[0].predicate, off[1].data.refillsAtInitiative], [undefined, undefined]);
  const on = submit(off, {0: {while: "@bloodied"}, 1: {refillsEachRound: true}, 2: {appliesTo: "save"}}).ruleElements;
  assert.deepEqual(on.slice(0, 2), rules.slice(0, 2));
  assert.deepEqual(submit(on, {2: {appliesTo: "dc.spell"}}).ruleElements[2].data.domains, ["dc.spell"]);
});

test("a rule only Advanced can edit survives a form that posts nothing for it, wherever it stands (no data loss)", () => {
  const pool = {id: "pool", type: "GrantResource", data: {resourceId: "extra-attack", label: "Extra Attack", maximum: 1, recovery: "none"}};
  const extra = {id: "extra", type: "ExtraAttack", data: {resourceId: "extra-attack"}};
  const [poolRow] = rulesToRows([pool], {abilities});
  // Extra Attack's feature: the pool's row is posted, the ExtraAttack rule shows no inputs.
  const after = rowsToRules({0: {...poolRow, maximum: "2"}}, [pool, extra], {abilities});
  assert.deepEqual(after.ruleElements.map(rule => rule.id), ["pool", "extra"]);
  assert.equal(after.ruleElements[0].data.maximum, 2);
  assert.deepEqual(after.ruleElements[1], extra);
  const before = rowsToRules({1: {...poolRow, maximum: "3"}}, [extra, pool], {abilities});
  assert.deepEqual(before.ruleElements[0], extra, "rows stay matched by their index");
  assert.equal(before.ruleElements[1].data.maximum, 3);
});

test("an ability score is a rule row: which ability, how it changes, the score and its maximum", () => {
  const belt = {id: "belt", type: "AbilityScore", data: {ability: "might", mode: "upgrade", value: 21}};
  assert.deepEqual(ruleGaps([belt], {abilities}), []);
  const [row] = rulesToRows([belt], {abilities});
  assert.deepEqual([row.kind, row.ability, row.scoreMode, row.scoreValue], ["abilityScore", "might", "upgrade", 21]);
  assert.equal(submit([belt], {}).changed, false);
  const stone = submit([belt], {0: {ability: "fortitude", scoreMode: "add", scoreValue: "2", scoreMaximum: "20"}});
  assert.deepEqual(stone.ruleElements[0].data, {ability: "fortitude", mode: "add", value: 2, maximum: 20});
  assert.equal(defaultRule("abilityScore", "new").type, "AbilityScore");
});

test("a sense row (GrantSense): its sense and range, edited and rebuilt", () => {
  const rules = [defaultRule("sense", "devils-sight")];
  assert.deepEqual(rules[0].data, {sense: "darkvision", range: 60});
  const [row] = rulesToRows(rules, {abilities});
  assert.deepEqual([row.kind, row.sense, row.range], ["sense", "darkvision", 60]);
  const edited = rowsToRules(form([{...row, sense: "truesight", range: "120"}]), rules, {abilities}).ruleElements;
  assert.deepEqual([edited[0].type, edited[0].data], ["GrantSense", {sense: "truesight", range: 120}]);
  assert.deepEqual(ruleGaps(edited), [], "nothing it can't show");
});

test("a compulsion's row (Compel) keeps its rule valid whatever is chosen", () => {
  const rules = [defaultRule("compel", "rage")];
  const [row] = rulesToRows(rules, {abilities});
  assert.deepEqual([row.compelMove, row.compelAttack, row.compelForced], ["", "nearest", true]);
  const edit = changes => rowsToRules(form([{...row, ...changes}]), rules, {abilities}).ruleElements[0].data;
  assert.deepEqual(edit({compelMove: "within", compelAttack: "", compelForced: false}), {move: "within", feet: 30});
  assert.deepEqual(edit({compelMove: "random", compelAttack: "random", compelForced: false, compelAnchor: "nearest"}), {move: "random", attack: "random", forced: true});
  assert.deepEqual(edit({compelAttack: "anchor", compelAnchor: "condition", compelCondition: "lure"}), {attack: "anchor", anchor: {condition: "lure"}, forced: true});
  assert.deepEqual(edit({compelAttack: ""}), {attack: "nearest", forced: true}, "a compulsion to nothing is none");
  const stored = [{schemaVersion: 1, id: "c", type: "Compel", data: {move: "outside", feet: 10, anchor: {condition: "lure"}}}];
  assert.deepEqual([ruleGaps(stored), ruleIssues(stored)], [[], []]);
  assert.deepEqual(rowsToRules(form(rulesToRows(stored, {abilities})), stored, {abilities}).ruleElements, stored);
});

test("a sense may notice only some creatures, and a creature be unseen by some (Unseen): each row's choice of them", () => {
  const rules = [defaultRule("sense", "scent"), defaultRule("unseen", "shroud")];
  const [sense, unseen] = rulesToRows(rules, {abilities});
  assert.deepEqual([sense.creature, unseen.creature], ["", "undead"]);
  const {ruleElements: edited} = rowsToRules(form([{...sense, sense: "blindsight", senseAdd: true, creature: "damaged"}, {...unseen, creature: "from:charmed"}]), rules, {abilities});
  assert.deepEqual(edited.map(({data}) => data), [{sense: "blindsight", range: 60, of: {equals: {path: "damaged", value: true}}},
    {by: {equals: {path: "fromSource.charmed", value: true}}}]);
  assert.deepEqual([ruleGaps(edited), ruleIssues(edited)], [[], []]);
  const back = rowsToRules(form([{...rulesToRows(edited, {abilities})[0], sense: "darkvision"}]), edited.slice(0, 1), {abilities}).ruleElements;
  assert.deepEqual(back[0].data, {sense: "darkvision", range: 60}, "Darkvision is of everything");
  const own = [{schemaVersion: 1, id: "own", type: "GrantSense", data: {sense: "truesight", range: 10, of: {hasCondition: "prone"}}}];
  assert.deepEqual([rulesToRows(own, {abilities})[0].creatureReadOnly, ruleGaps(own)], [true, ["GrantSense.of"]]);
  const refused = [{sense: "darkvision", range: 60, of: {bloodied: true}}, {sense: "blindsight", range: 60, extend: true, of: {bloodied: true}},
    {sense: "blindsight", range: 60, of: "undead"}, {sense: "blindsight", range: 60, of: {nonsense: 1}}];
  assert.equal(ruleIssues(refused.map((data, index) => ({schemaVersion: 1, id: `r${index}`, type: "GrantSense", data}))).length, 4);
  assert.equal(ruleIssues([{schemaVersion: 1, id: "u", type: "Unseen", data: {}}]).length, 1);
});

test("a language row (GrantLanguage): its language and Telepathy's range, edited and rebuilt", async () => {
  const rules = [defaultRule("language", "tongue")];
  assert.deepEqual(rules[0].data, {language: "common"});
  const [row] = rulesToRows(rules, {abilities});
  assert.deepEqual([row.kind, row.language], ["language", "common"]);
  const edited = rowsToRules(form([{...row, language: "telepathy", range: "120"}]), rules, {abilities}).ruleElements;
  assert.deepEqual([edited[0].type, edited[0].data], ["GrantLanguage", {language: "telepathy", range: 120}]);
  const plain = rowsToRules(form([{...row, language: "elvish", range: ""}]), rules, {abilities}).ruleElements;
  assert.deepEqual(plain[0].data, {language: "elvish"}, "no range for a language spoken in the ordinary way");
  const {grantedLanguagesFromRuleElements} = await import("../module/helpers/rule-elements.mjs");
  assert.deepEqual(grantedLanguagesFromRuleElements([{ruleElements: [...edited, {schemaVersion: 1, id: "tongues", type: "GrantLanguage",
    data: {language: "any", spokenOnly: true, understood: true}}]}]).map(({source: _source, ...grant}) => grant),
  [{language: "telepathy", range: 120, spokenOnly: false, writtenOnly: false, understood: false, bond: false},
    {language: "any", range: null, spokenOnly: true, writtenOnly: false, understood: true, bond: false}]);
});

test("a test offer row: what it adds or does, its pool, a chosen number of uses, whose rolls", () => {
  const start = [defaultRule("testOffer", "nudge")];
  assert.deepEqual(ruleIssues(start), []);
  const write = (fields, rules=start) => submit(rules, {0: fields}).ruleElements;
  const data = (...args) => write(...args)[0].data;
  const many = write({offerCheck: true, offerPool: "embers", offerAmount: "2", offerSpendMax: "3", offerSpendPer: "2", offerRange: "30", offerSide: "both"});
  assert.deepEqual(many[0].data, {tests: ["check", "save"], pool: "embers", add: 2, range: 30, side: "both", spend: {max: 3, per: 2}});
  assert.deepEqual([ruleGaps(many), ruleIssues(many)], [[], []]);
  assert.equal(submit(many, {}).changed, false);
  assert.deepEqual(data({offerAmount: "2d4"}), {tests: ["save"], pool: "points", faces: 4, number: 2});
  assert.deepEqual(data({offerChange: "succeed"}, many), {tests: ["check", "save"], pool: "embers", range: 30, succeed: true}, "never an attack, one use");
  assert.deepEqual(data({offerChange: "disadvantage"}, many), {tests: ["check", "save"], pool: "embers", range: 30, side: "both", before: "disadvantage"});
  // A foe's roll decided: only a rule for foes may, so choosing it turns the rule to foes.
  assert.deepEqual(data({offerChange: "fail"}, many), {tests: ["check", "save"], pool: "embers", range: 30, side: "foes", fail: true});
  assert.deepEqual(data({offerChange: "reroll"}, write({offerChange: "normal"})), {tests: ["save"], pool: "points", reroll: true});
  assert.deepEqual(ruleGaps([{...start[0], data: {tests: ["attack"], before: ["advantage", "disadvantage"]}}]), ["TestOffer.before"], "a choice of both is Advanced's");
  const natural = write({offerChange: "setNatural"});
  assert.deepEqual(data({offerNatural: "18", offerReaction: true, offerAnyResult: true, while: "raging"}, natural),
    {tests: ["save"], pool: "points", setNatural: 18, reaction: true, anyResult: true});
  assert.deepEqual(submit(natural, {0: {offerNatural: "21"}}).errors.map(error => [error.field, error.key]), [["rules.0.offerNatural", "D20Needed"]]);
  assert.deepEqual(data({offerAmount: "1d4 + 1"}), {tests: ["save"], pool: "points", faces: 4, add: 1}, "dice and a number together");
  const together = [{...start[0], data: {tests: ["save"], pool: "points", faces: 4, number: 2, addAbility: "wits"}}];
  assert.deepEqual([ruleGaps(together), submit(together, {}).changed], [[], false]);
  assert.deepEqual(submit(start, {0: {offerAmount: "1d4 + 1d6"}}).errors.map(error => [error.field, error.key]), [["rules.0.offerAmount", "DiceOnly"]]);
  // The offer rolls a fixed number of dice: a worked-out one is refused, not written as one die.
  assert.deepEqual(submit(start, {0: {offerAmount: "(prof)d4"}}).errors.map(error => [error.field, error.key]), [["rules.0.offerAmount", "DiceOnly"]]);
  assert.deepEqual(ruleGaps([{...start[0], data: {tests: ["attack"], pool: "points", forceHit: true}}]), ["TestOffer.forceHit"]);
  const table = [{...start[0], data: {tests: ["save"], pool: "points", faces: {type: "table", key: {type: "proficiency-bonus"}, rows: {2: 6}}}}];
  assert.deepEqual(ruleGaps(table), ["TestOffer.amount"], "a die that grows is Advanced's");
  assert.equal(submit(table, {}).changed, false);
});

test("light, ceiling, Armor Class, Unaffected and Allow rows write their rules, valid from the start", () => {
  const kinds = ["light", "cap", "armorClass", "rollOutcome", "unaffected", "allow"];
  const rules = kinds.map(kind => defaultRule(kind, kind));
  assert.deepEqual([ruleGaps(rules, {abilities}), ruleIssues(rules), submit(rules, {}).changed], [[], [], false]);
  const written = submit(rules, {0: {bright: "15", dim: "10", angle: "60"},
    1: {caps: {movement: false, reaction: true}, capOther: "Ember", maximum: "1"},
    2: {amount: "17", armorKind: "minimum"}, 4: {anyTags: "", allTags: "spell:ember-rain", notTags: "attack"},
    5: {lifts: "hushed", anyTags: "attack"}}).ruleElements;
  assert.deepEqual(written.map(rule => rule.data), [{bright: 15, dim: 15, angle: 60}, {resources: ["reaction", "Ember"], maximum: 1},
    {value: 17, minimum: true}, rules[3].data, {actions: {tagsAll: ["spell:ember-rain"], notTagsAny: ["attack"]}},
    {lifts: "hushed", actions: {tagsAny: ["attack"]}}]);
  assert.deepEqual(ruleGaps(written, {abilities}), []);
  const none = submit(rules, {1: {caps: {movement: false}}, 4: {anyTags: " "}}).ruleElements;
  assert.deepEqual([none[1].data, none[4].data], [rules[1].data, rules[4].data], "a ceiling on nothing, or on no tag, keeps the stored one");
  const odd = {id: "o", type: "Unaffected", data: {actions: {any: [{tagsAny: ["spell"]}]}}};
  assert.deepEqual([ruleGaps([odd]), submit([odd], {0: {anyTags: "attack"}}).ruleElements[0]], [["Unaffected.actions"], odd]);
});

test("a roll outcome row: each outcome's own number, damage types and rolls", () => {
  const rules = [defaultRule("rollOutcome", "keen")];
  assert.deepEqual(rules[0].data, {domains: ["attack.weapon"], outcome: "critical-range", threshold: 19});
  assert.deepEqual(submit(rules, {0: {outcomeNumber: "21"}}).errors.map(error => [error.field, error.key]), [["rules.0.outcomeNumber", "WholeNumber"]]);
  for ( const outcome of Object.keys(ROLL_OUTCOMES) ) {
    const changed = submit(rules, {0: {outcome}}).ruleElements;
    assert.deepEqual([ruleGaps(changed, {abilities}), ruleIssues(changed)], [[], []], outcome);
    assert.equal(rulesToRows(changed, {abilities})[0].outcome, outcome);
  }
  const flaming = submit(submit(rules, {0: {outcome: "damage-types"}}).ruleElements, {0: {force: true, appliesTo: "damage.weapon"}}).ruleElements;
  assert.deepEqual(flaming[0].data, {domains: ["damage.weapon"], outcome: "damage-types", damageTypes: ["fire"], force: true});
  const other = [{id: "p", type: "RollOutcome", data: {domains: ["save.might"], outcome: "minimum-score"}}];
  assert.deepEqual([ruleGaps(other, {abilities}), submit(other, {0: {outcomeNumber: "3"}}).ruleElements], [["RollOutcome.outcome"], other]);
});

test("a limit on regaining Hit Points or Temporary Hit Points can only be 0: another number is an issue, not a rule that does nothing", () => {
  const cap = (resources, maximum) => ruleIssues([{id: "c", type: "ResourceCap", data: {resources, maximum}}]).length;
  assert.deepEqual([cap(["healing"], 5), cap(["reaction", "temporaryHealth"], 1), cap(["healing"], {type: "constant", value: 5})], [1, 1, 1]);
  assert.deepEqual([cap(["healing", "temporaryHealth"], 0), cap(["movement"], 5)], [0, 0]);
  assert.deepEqual([cap(["attacks"], 1), cap(["attacks"], 2)], [0, 1], "one attack an Attack action, no other number");
});

test("a bonus to attacks or damage may ask what kind of creature is attacked, as its engine reads it; a check's may not", () => {
  const bonus = domain => ruleIssues([{id: "b", type: "Modifier", data: {domains: [domain], modifier: {type: "status", value: 2}},
    predicate: {equals: {path: "attack.targetType", value: "undead"}}}]).length;
  assert.deepEqual(["attack", "attack.melee", "damage", "damage.weapon", "check"].map(bonus), [0, 0, 0, 0, 1]);
});

test("a proficiency row, a resistance by cause, and a condition on the target", () => {
  const start = [defaultRule("proficiency", "deft"), defaultRule("resistance", "shell"), defaultRule("rollOutcome", "bane")];
  assert.deepEqual([ruleGaps(start, {abilities}), ruleIssues(start), submit(start, {}).changed], [[], [], false]);
  const rules = submit(start, {0: {appliesTo: "tool", tool: "Glass Harp", level: "expertise"}, 1: {from: "Spell, area"},
    2: {outcome: "double", appliesTo: "damage.weapon", while: "@target:object"}}).ruleElements;
  assert.deepEqual(rules[0].data, {domains: ["tool.glass harp"], level: "expertise"});
  assert.deepEqual(rules[1].data.from, ["spell", "area"]);
  assert.deepEqual([rules[2].data.outcome, rules[2].predicate], ["double", {equals: {path: "attack.targetType", value: "object"}}]);
  assert.deepEqual([ruleGaps(rules, {abilities}), ruleIssues(rules), submit(rules, {}).changed], [[], [], false]);
  const [tool, resisted, bane] = rulesToRows(rules, {abilities});
  assert.deepEqual([tool.appliesTo, tool.tool, resisted.from, bane.while], ["tool", "glass harp", "spell, area", "@target:object"]);
  const skill = submit(rules, {0: {appliesTo: "check.stealth"}, 1: {from: ""}}).ruleElements;
  assert.deepEqual([skill[0].data.domains, "from" in skill[1].data], [["check.stealth"], false]);
});

test("\"damage\" in what a Trigger does is an issue on an event that tells none, not on a damage event or in a rule it gives", () => {
  const half = {type: "divide", numerator: {type: "context", path: "event.data.damage"}, denominator: {type: "constant", value: 2}, round: "floor"};
  const trigger = (event, action) => ({schemaVersion: 1, id: "t", type: "Trigger", data: {kind: "reaction", event, action: {schemaVersion: 1, id: "a", label: "A", ...action}}});
  const heal = {healing: [{id: "h", expression: half}]};
  assert.deepEqual(["attack.hit", "turn.started", "damage.applied", "damage.taken", "creature.dropped"]
    .map(event => ruleIssues([trigger(event, heal)]).length), [1, 1, 0, 0, 0]);
  assert.equal(ruleIssues([trigger("attack.hit", {effects: [{id: "e", type: "effect", name: "Echo", ruleElements: [trigger("damage.taken", heal)]}]})]).length, 0);
});

test("a sense added to, a light that is sunlight and a reach bonus are row fields", () => {
  const rules = [{schemaVersion: 1, id: "a", type: "GrantSense", data: {sense: "darkvision", range: 60}},
    {schemaVersion: 1, id: "b", type: "GrantLight", data: {bright: 20, dim: 40}},
    {schemaVersion: 1, id: "c", type: "Modifier", data: {domains: ["reach"], value: 5, modifierType: "untyped"}}];
  const set = submit(rules, {0: {senseAdd: true}, 1: {sunlight: true}}).ruleElements;
  assert.deepEqual([set[0].data, set[1].data], [{sense: "darkvision", range: 60, add: true}, {bright: 20, dim: 40, sunlight: true}]);
  assert.deepEqual([ruleGaps(set, {abilities}), ruleIssues(set)], [[], []]);
  const extended = submit(set, {0: {senseExtend: true}}).ruleElements;
  assert.deepEqual(extended[0].data, {sense: "darkvision", range: 60, extend: true}, "one or the other: the box just ticked");
  assert.deepEqual([submit(extended, {0: {senseAdd: true}}).ruleElements[0].data.extend, ruleGaps(extended, {abilities})], [undefined, []]);
  assert.deepEqual(submit(set, {0: {senseAdd: false}, 1: {sunlight: false}}).ruleElements.map(rule => rule.data), rules.map(rule => rule.data));
});

test("a bonus to healing received may count on magical healing only; its maximum and a rest's Hit Point Dice never know it", () => {
  const magical = (type, data) => ruleIssues([{schemaVersion: 1, id: "h", type, predicate: {tagsAny: ["magical"]}, data}]).length;
  assert.deepEqual(["healing.received", "healing.received.multiplier", "healing.received.hitDie"]
    .map(domain => magical("Modifier", {domains: [domain], value: 2, modifierType: "untyped"})), [0, 0, 1]);
  assert.equal(magical("RollOutcome", {domains: ["healing.received"], outcome: "maximum"}), 1);
});

test("a flying Speed row holds its creature up and sets it down unhurt; another mode has neither, and a fall's statistics are offered", () => {
  const rules = [{schemaVersion: 1, id: "up", type: "GrantMovement", data: {mode: "fly", distance: 0, aloft: 20, safeDescent: true}}];
  assert.deepEqual(ruleGaps(rules, {abilities}), []);
  const [row] = rulesToRows(rules, {abilities});
  assert.deepEqual([row.aloft, row.safeDescent], [20, true]);
  assert.deepEqual(submit(rules, {0: {aloft: "40", safeDescent: false}}).ruleElements[0].data, {mode: "fly", distance: 0, aloft: 40});
  assert.deepEqual(submit(rules, {0: {mode: "climb"}}).ruleElements[0].data, {mode: "climb", distance: 0});
  assert.deepEqual(["fall.ignored", "fall.glide"].filter(domain => !ruleDomains("bonus", abilities).includes(domain)), []);
});

test("a Trigger whose own Action the authority would refuse is an issue; an amount worked out needs no fixed one", () => {
  const issues = action => ruleIssues([{schemaVersion: 1, id: "t", type: "Trigger", data: {event: "turn.started", action: {schemaVersion: 1, id: "a", label: "A", targeting: {type: "self"}, ...action}}}]);
  assert.match(issues({damage: [{damageType: "fire", expression: "1d6"}]})[0].text, /^action\.damage\.0\.expression: /);
  assert.match(issues({healing: [null]})[0].text, /^action\.healing\.0/);
  assert.deepEqual(issues({damage: [{damageType: "fire", expression: {type: "dice", number: 1, faces: 6}}]}), []);
  const restore = {resourceId: "focus", amount: 0};
  assert.equal(issues({restores: [restore]}).length, 1);
  assert.deepEqual(issues({restores: [{...restore, amountExpression: {type: "constant", value: 4}}]}), []);
});
