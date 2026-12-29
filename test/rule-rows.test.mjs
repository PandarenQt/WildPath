import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import test from "node:test";

import {WILDPATH} from "../module/config.mjs";
import {defaultRule, ROLL_OUTCOMES, WHILE_PREDICATES} from "../module/helpers/rule-builder.mjs";

const lang = JSON.parse(readFileSync(new URL("../lang/en.json", import.meta.url), "utf8"));
const lookup = key => key.split(".").reduce((node, part) => node?.[part], lang);
const format = (key, data={}) => String(lookup(key) ?? key).replace(/\{(\w+)\}/gu, (_, name) => data[name] ?? "");

function withGlobals(t) {
  const previous = {game: globalThis.game, CONFIG: globalThis.CONFIG};
  globalThis.game = {i18n: {localize: key => format(key), format}};
  globalThis.CONFIG = {WILDPATH};
  t.after(() => Object.assign(globalThis, previous));
}

const bonus = {schemaVersion: 1, id: "bonus", type: "Modifier", data: {domains: ["attack.melee"], value: 1}};
const aura = {schemaVersion: 1, id: "aura", type: "Aura", data: {radius: 10, affects: "allies", ruleElements: [
  {schemaVersion: 1, id: "ward", type: "Modifier", data: {domains: ["defense.ac"], value: 1}}]}};

test("rule rows are named by list and index, an aura's own rules under it", async t => {
  withGlobals(t);
  const {ruleRowsContext} = await import("../module/applications/rule-rows.mjs");
  const {rows} = ruleRowsContext([bonus, aura], {prefix: "wildpath.rules", list: "item"});
  assert.deepEqual(rows.map(row => [row.name, row.kind]), [["wildpath.rules.0", "bonus"], ["wildpath.rules.1", "aura"]]);
  assert.equal(rows[0].isBonus, true);
  assert.equal(rows[1].rules[0].name, "wildpath.rules.1.rules.0", "the aura's rule is named under it");
  assert.equal(rows[1].rules[0].path, "1.0");
});

test("a draft's typed values and errors show on their rows", async t => {
  withGlobals(t);
  const {ruleRowsContext} = await import("../module/applications/rule-rows.mjs");
  const {rows} = ruleRowsContext([bonus], {prefix: "wildpath.rules", list: "item", draft: {0: {amount: "2 * prof +"}},
    errors: [{field: "wildpath.rules.0.amount", key: "Unexpected", data: {token: "+"}}]});
  assert.equal(rows[0].amount, "2 * prof +", "what was typed stays");
  assert.equal(typeof rows[0].errors.amount, "string");
  assert.doesNotMatch(rows[0].errors.amount, /^WILDPATH\./u, "the error is in words");
});

test("a statistic is named in words, and every choice a rule row offers has copy", async t => {
  withGlobals(t);
  const {ruleRowsContext} = await import("../module/applications/rule-rows.mjs");
  const {rows, ctx} = ruleRowsContext([bonus], {prefix: "wildpath.rules", list: "item"});
  const domains = rows[0].appliesToChoices;
  assert.equal(domains["attack.melee"], lookup("WILDPATH.RULES.Domain.attackMelee"));
  assert.equal(domains["dc.spell"], lookup("WILDPATH.RULES.Domain.spellDc"));
  assert.equal(domains["save.agility"], format("WILDPATH.RULES.Domain.saveOf", {ability: format(WILDPATH.ABILITIES.agility.label)}));
  const labels = Object.entries(ctx).filter(([name]) => !["list", "editable", "recharge"].includes(name))
    .flatMap(([, choices]) => Object.values(choices)).filter(label => typeof label === "string" && label.startsWith("WILDPATH."));
  assert.ok(labels.length > 50);
  assert.deepEqual(labels.filter(label => typeof lookup(label) !== "string"), []);
  assert.deepEqual(ctx.recharge.map(entry => entry.value), ["", 6, 5, 4, 3, 2], "No recharge first, then 6 down to 2");
});

test("\"This weapon\" is offered on gear, elsewhere only where it is already set", async t => {
  withGlobals(t);
  const {ruleRowsContext} = await import("../module/applications/rule-rows.mjs");
  const offered = (gear, domain) => "weapon.{item}" in ruleRowsContext([{...defaultRule("proficiency", "p"), data: {domains: [domain]}}],
    {prefix: "wildpath.rules", list: gear ? "item" : "effect", gear}).rows[0].appliesToChoices;
  assert.deepEqual([offered(true, "save"), offered(false, "save"), offered(false, "weapon.{item}")], [true, false, true]);
});

test("a trigger row offers its moment's choices, a draft over them, and the ending moment only on an effect", async t => {
  withGlobals(t);
  const {ruleRowsContext} = await import("../module/applications/rule-rows.mjs");
  const {TRIGGER_MOMENTS} = await import("../module/helpers/trigger-builder.mjs");
  const shown = (list, rule, more={}) => ruleRowsContext([rule], {prefix: "wildpath.rules", list, ...more});
  const trigger = defaultRule("trigger", "ember");
  const {rows: [row], ctx} = shown("item", trigger, {draft: {0: {action: {damage: {0: {formula: "1d6 +"}}}}},
    errors: [{field: "wildpath.rules.0.action.damage.0.formula", key: "Unexpected", data: {token: "+"}}]});
  assert.equal(row.t.damage[0].field, "wildpath.rules.0.action.damage.0");
  assert.deepEqual([row.t.damage[0].formula, row.t.damage[0].invalid, row.t.errors.length], ["1d6 +", true, 1]);
  assert.equal("ended" in row.t.moments, false);
  // "Only with this item" where the Item attacks, on its creature's own hit; one already set is always shown.
  const named = (more, rule=trigger) => shown("item", rule, more).rows[0].t.canNameThis;
  const struck = {draft: {0: {when: "struck"}}};
  const set = structuredClone(trigger);
  set.data.match.tagsAll = ["item:{item}"];
  assert.deepEqual([named({}), named({ownAttack: true}), named({ownAttack: true, ...struck}), named({}, set)], [false, true, false, true]);
  assert.equal(typeof lookup("WILDPATH.RULES.Trigger.WithThis"), "string");
  assert.match(readFileSync(new URL("../templates/item/rule-rows.hbs", import.meta.url), "utf8"), /#if row\.t\.canNameThis[^\n]*name=\(concat row\.name "\.withThis"\)/u);
  const effect = shown("effect", trigger).rows[0].t;
  // Gear going on is offered on gear alone, attuning on gear that needs it, as is when a rule of it counts.
  const gearOnly = ["equipped", "attuned"];
  assert.deepEqual(Object.keys(effect.moments), Object.keys(TRIGGER_MOMENTS).filter(when => !gearOnly.includes(when)));
  const offered = more => { const {t, attunements} = shown("item", trigger, more).rows[0]; return [...gearOnly.filter(when => when in t.moments), ...Object.keys(attunements ?? {})]; };
  assert.deepEqual([offered({}), offered({gear: true}), offered({gear: true, attunes: true})], [[], ["equipped"], ["equipped", "attuned", "", "unattuned"]]);
  const plain = shown("item", bonus, {attunes: true}).rows[0].attunements;
  assert.deepEqual([Object.keys(plain), shown("item", bonus).rows[0].attunements], [["", "any", "unattuned"], null]);
  assert.deepEqual([...Object.values(plain), ...gearOnly.map(when => `WILDPATH.RULES.Trigger.When.${when}`)].filter(label => typeof lookup(label) !== "string"), []);
  assert.equal("trigger" in ctx.nestedKinds, true);
  const inAura = shown("effect", {...defaultRule("aura", "glow"), data: {radius: 10, affects: "allies", ruleElements: [trigger]}}).rows[0].rules[0].t.moments;
  assert.deepEqual(Object.keys(effect.moments).filter(when => !(when in inAura)), ["ended", "every", "hour"], "an aura's has nothing of its own to end or to count time on");
  const who = Object.values(TRIGGER_MOMENTS).flatMap(moment => moment.who).map(each => `WILDPATH.RULES.Trigger.Who.${each}`);
  assert.deepEqual([...Object.values(effect.moments), ...who].filter(label => typeof lookup(label) !== "string"), []);
});

test("a while on a status no condition lists stays chosen: an untouched form would drop it", async t => {
  withGlobals(t);
  const {ruleRowsContext} = await import("../module/applications/rule-rows.mjs");
  const {rows} = ruleRowsContext([{...bonus, predicate: {hasCondition: "kindled"}}], {prefix: "wildpath.rules", list: "item"});
  assert.equal(rows[0].whileChoices.kindled, "kindled");
});

test("light, ceiling, Armor Class, roll outcome and tag rows have copy for every choice, and an aura grants only the limits of them", async t => {
  withGlobals(t);
  const {ruleRowsContext} = await import("../module/applications/rule-rows.mjs");
  const kinds = ["light", "cap", "armorClass", "unaffected", "allow", "creatureType", "unseen"];
  const rules = [...kinds.map(kind => defaultRule(kind, kind)), ...Object.keys(ROLL_OUTCOMES).map(outcome => ({id: outcome, type: "RollOutcome",
    data: {outcome: outcome === "critical-widen" ? "critical-range" : outcome, widen: 1}}))];
  const {rows, ctx} = ruleRowsContext(rules, {prefix: "wildpath.rules", list: "item"});
  assert.deepEqual(rows.slice(6).flatMap(row => Object.values(row.appliesToChoices)).filter(label => /WILDPATH|undefined/u.test(label)), []);
  assert.deepEqual(rows[1].capChoices.filter(choice => typeof lookup(choice.label) !== "string"), []);
  assert.deepEqual(rows[1].capChoices.filter(choice => choice.on).map(choice => choice.id), ["movement"]);
  assert.deepEqual(Object.values(ctx.sensed).filter(label => /undefined/u.test(label) || (label.startsWith("WILDPATH.") && (typeof lookup(label) !== "string"))), []);
  assert.deepEqual([...kinds, "rollOutcome"].filter(kind => kind in ctx.nestedKinds), ["cap"]);
});

test("a rule of a kind an aura can't grant, already in one, keeps its kind in the choices: an untouched form would else post the first", async t => {
  withGlobals(t);
  const {ruleRowsContext} = await import("../module/applications/rule-rows.mjs");
  const kinds = ["bonus", "light", "cap", "armorClass", "rollOutcome", "unaffected", "allow", "forbid"];
  const {rows} = ruleRowsContext([{...aura, data: {...aura.data, ruleElements: kinds.map(kind => defaultRule(kind, kind))}}],
    {prefix: "wildpath.rules", list: "item"});
  for ( const row of rows[0].rules ) assert.equal(typeof lookup(row.kinds[row.kind]), "string", row.kind);
  assert.equal("light" in rows[0].rules[0].kinds, false, "others are not offered");
  assert.equal("light" in rows[0].kinds, true);
  const template = readFileSync(new URL("../templates/item/rule-rows.hbs", import.meta.url), "utf8");
  assert.match(template, /selectOptions row\.kinds selected=row\.kind/u);
});

test("only a rule judged on an attack or its damage offers what its target is; one already chosen stays", async t => {
  withGlobals(t);
  const {ruleRowsContext} = await import("../module/applications/rule-rows.mjs");
  const target = {...bonus, predicate: WHILE_PREDICATES["@target:undead"]};
  const {rows} = ruleRowsContext([{...bonus, data: {...bonus.data, domains: ["check"]}}, defaultRule("rollOutcome", "bane"), target,
    defaultRule("proficiency", "deft"), bonus], {prefix: "wildpath.rules", list: "item"});
  assert.equal("@target:undead" in rows[0].whileChoices, false);
  assert.ok("@target:undead" in rows[4].whileChoices, "a bonus to an attack does");
  assert.match(rows[1].whileChoices["@target:undead"], new RegExp(format("WILDPATH.CREATURE_TYPES.Undead"), "u"));
  assert.match(rows[1].whileChoices["@target:object"], new RegExp(format("WILDPATH.RULES.While.object"), "u"));
  assert.match(rows[2].whileChoices["@target:undead"] ?? "", new RegExp(format("WILDPATH.CREATURE_TYPES.Undead"), "u"), "a stored one is kept, by name");
  assert.equal(rows[3].appliesToChoices.tool, lookup("WILDPATH.RULES.Domain.tool"));
});

test("a compulsion is offered on an effect, on an Item only where one already is", async t => {
  withGlobals(t);
  const {ruleRowsContext} = await import("../module/applications/rule-rows.mjs");
  const offered = (list, kind) => "compel" in ruleRowsContext([defaultRule(kind, "r")], {prefix: "wildpath.rules", list}).rows[0].kinds;
  assert.deepEqual([offered("effect", "bonus"), offered("effect:0", "bonus"), offered("item", "bonus"), offered("item", "compel")], [true, true, false, true]);
});
