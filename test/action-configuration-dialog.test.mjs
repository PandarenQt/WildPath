import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {fittingSlots, limitTicks, promptActionConfiguration, renderConfigurationPreview} from "../module/adapters/foundry-v14-prompt-adapter.mjs";
import {WILDPATH} from "../module/config.mjs";
import {resolveActionConfiguration} from "../module/helpers/action-configuration.mjs";
import {refusalMessage} from "../module/helpers/refusal-messages.mjs";
import {atCastLevel} from "../module/helpers/spellcasting.mjs";
import {packed, srdItem} from "./fixtures/packed.mjs";

const definition = packed("actions", "scaling-bolt").system.definition;
const actorSystem = {resources: {action: {value: 1, max: 1}},
  pools: [{id: "spell-slot.1", label: "1st-level slot", value: 1, max: 1}, {id: "spell-slot.2", label: "2nd-level slot", value: 1, max: 1}]};

test("an Action's choices are asked before use, and the answer is the authority's own {choices} shape", async () => {
  let shown = null;
  const DialogV2 = {input: async options => { shown = options; return {"choice:casting-resource": "payment-1-2"}; }};
  const choices = await promptActionConfiguration({definition, actorSystem, name: "Scaling Bolt", DialogV2});
  assert.deepEqual(choices, {"casting-resource": {paymentOptionId: "payment-1-2"}});
  assert.match(shown.content, /payment-1-1/u, "every payable slot is offered");
  assert.match(shown.content, /wildpath-configuration-preview/u, "the dialog has a live preview");

  const cancelled = await promptActionConfiguration({definition, actorSystem, DialogV2: {input: async () => null}});
  assert.equal(cancelled, null, "a cancelled dialog cancels the use");
  const plain = {...definition, configuration: []};
  assert.equal(await promptActionConfiguration({definition: plain, actorSystem, DialogV2}), undefined, "no choices, no dialog");
});

test("a readied spell's slot, one option that spends nothing, is not asked; a Ritual's is", async () => {
  const unasked = {input: async () => assert.fail("no dialog")};
  const held = atCastLevel(srdItem("fireball").system.definition, 3);
  const choices = await promptActionConfiguration({definition: held, actorSystem, DialogV2: unasked});
  assert.equal(resolveActionConfiguration({definition: held, actorSystem, choices}).configuration.castingLevel, 3);
  const ritual = structuredClone(held);
  ritual.configuration[0].metadata.freeCastAs = {label: "Ritual"};
  assert.equal(await promptActionConfiguration({definition: ritual, actorSystem, DialogV2: {input: async () => null}}), null, "asked");
});

test("Aid's dialog says its number is Hit Points", () => {
  const line = slot => renderConfigurationPreview({definition: srdItem("aid").system.definition, actorSystem: {...actorSystem,
    pools: [2, 3].map(level => ({id: `spell-slot.${level}`, label: `Level ${level}`, value: 1, max: 1}))},
    choices: {"spell-slot": {resourceId: `spell-slot.${slot}`}}});
  for ( const [slot, amount] of [[2, 5], [3, 10]] ) {
    assert.ok(line(slot).includes(`<dt>WILDPATH.PROMPT.Configure.MaxHitPoints</dt><dd>+${amount}</dd>`), line(slot));
  }
});

test("the preview shows what a choice makes: the slot it spends and the scaled dice", () => {
  const html = renderConfigurationPreview({definition, actorSystem, choices: {"casting-resource": {resourceId: "spell-slot.2"}}});
  assert.match(html, /WILDPATH\.SPELLCASTING\.SlotCost/u);
  assert.match(html, /3~18 fire \(3d6\)/u);
  const first = renderConfigurationPreview({definition, actorSystem, choices: {"casting-resource": {resourceId: "spell-slot.1"}}});
  assert.match(first, /2~12 fire \(2d6\)/u);
});

test("the preview says why the choices can't be used: the Action is already spent", t => {
  const {game} = globalThis;
  t.after(() => { globalThis.game = game; });
  globalThis.game = {user: {isGM: false}, i18n: {localize: key => key, format: key => key}};
  const html = renderConfigurationPreview({definition: {...definition, costs: {allOf: [{capability: "action", amount: 1}]}}, actorSystem: {...actorSystem, resources: {action: {value: 0, max: 1}}},
    choices: {"casting-resource": {resourceId: "spell-slot.1"}}});
  assert.match(html, /WILDPATH\.NOTIFY\.PaymentUnavailable/u);
});

test("an empty number box is no answer, and a number out of bounds is refused in plain words, also to the GM", async t => {
  const {game} = globalThis;
  t.after(() => { globalThis.game = game; });
  globalThis.game = {user: {isGM: true}, i18n: {localize: key => key, format: key => key}};
  const read = {...definition, costs: {allOf: [{capability: "action", amount: 1}]},
    configuration: [{id: "hours", type: "number", label: "Hours", required: true, min: 1, max: 48}]};
  const answer = async value => promptActionConfiguration({definition: read, actorSystem, DialogV2: {input: async () => ({"choice:hours": value})}});
  assert.deepEqual(await answer(null), {});
  assert.deepEqual(await answer(""), {});
  assert.deepEqual(await answer("0"), {hours: 0});
  assert.deepEqual(await answer(3), {hours: 3});
  assert.match(renderConfigurationPreview({definition: read, actorSystem, choices: {}}), /WILDPATH\.REFUSAL\.ChoiceMissing/u);
  assert.match(renderConfigurationPreview({definition: read, actorSystem, choices: {hours: 49}}), /WILDPATH\.REFUSAL\.InvalidChoice/u);
});

test("a spell chosen beside a slot it can't use takes the lowest that fits; a slot chosen by hand stays, with the reason in words", t => {
  const {game} = globalThis;
  t.after(() => { globalThis.game = game; });
  globalThis.game = {user: {isGM: false}, i18n: {localize: key => key, format: key => key}};
  const spell = (id, level) => ({id, value: id, label: id, effects: [{type: "require-level", levelChoiceId: "slot", ...level}]});
  const ready = {schemaVersion: 1, id: "action:ready", label: "Ready", costs: {allOf: [{capability: "action", amount: 1}]}, configuration: [
    {id: "spell", type: "select-one", label: "Spell", required: true, options: [spell("light", {min: 0, max: 0}), spell("shatter", {min: 2})]},
    {id: "slot", type: "resource", label: "Slot", required: true, cost: {anyOf: [[], ...[1, 2].map(level => [{capability: `spell-slot.${level}`, amount: 1}])]},
      levelByResourceId: {"spell-slot.1": 1, "spell-slot.2": 2}, metadata: {freeCastLevel: 0}}]};
  const options = [1, 2, 3].map(index => ({id: `payment-${index}-1`}));
  const requests = [{id: "spell", type: "select-one"}, {id: "slot", type: "resource", options}];
  const [free, , second] = options.map(option => option.id);
  const pick = (spellId, slot, changed) => fittingSlots({definition: ready, actorSystem, requests, changed,
    choices: {spell: {optionId: spellId}, slot: {paymentOptionId: slot}}});
  assert.deepEqual(pick("light", free, "spell"), {}, "a cantrip goes with no slot");
  assert.deepEqual(pick("shatter", free, "spell"), {slot: second});
  assert.deepEqual(pick("light", second, "spell"), {slot: free});
  assert.deepEqual(pick("shatter", free, "slot"), {}, "the user's own slot is not changed");
  assert.match(renderConfigurationPreview({definition: ready, actorSystem, choices: {spell: {optionId: "shatter"}, slot: {paymentOptionId: free}}}),
    /WILDPATH\.REFUSAL\.SlotLevel/u);
});

test("the preview shows the chosen damage type and a table's dice at the creature's own level (a Breath Weapon's 2d10 fire)", () => {
  const breath = {schemaVersion: 1, id: "action:breath", label: "Breath Weapon", costs: {allOf: [{capability: "action", amount: 1}]},
    targeting: {type: "area"}, area: {shape: "cone", size: {value: 15, unit: "ft"}}, save: {ability: "agility", dc: {value: 13}},
    damage: [{id: "damage-1", damageType: "acid", expression: {type: "table", key: {type: "character-level"},
      rows: {0: {type: "dice", number: 1, faces: 10}, 5: {type: "dice", number: 2, faces: 10}}}}],
    configuration: [{id: "damage-type-1", type: "damage-type", label: "Damage type", required: true, allowedDamageTypes: ["acid", "fire"],
      effects: [{type: "replaceDamageType", componentIds: ["damage-1"], damageTypeChoiceId: "damage-type-1"}]}]};
  const html = renderConfigurationPreview({definition: breath, actorSystem: {...actorSystem, details: {level: 6}},
    choices: {"damage-type-1": "fire"}});
  assert.match(html, /2~20 fire \(2d10\)/u);
});

test("the preview names a damage type, an economy resource and a pool in words, not by their ids", t => {
  const lang = JSON.parse(readFileSync(new URL("../lang/en.json", import.meta.url), "utf8"));
  const find = key => key.split(".").reduce((node, part) => node?.[part], lang);
  globalThis.game = {i18n: {has: key => typeof find(key) === "string", localize: key => find(key) ?? key,
    format: (key, data={}) => (find(key) ?? key).replace(/\{(\w+)\}/gu, (_, name) => data[name] ?? "")}};
  globalThis.CONFIG = {WILDPATH};
  t.after(() => { delete globalThis.game; delete globalThis.CONFIG; });
  const bolt = {...definition, costs: {allOf: [...(definition.costs?.allOf ?? []), {capability: "action", amount: 1}]}};
  const html = renderConfigurationPreview({definition: bolt, actorSystem, choices: {"casting-resource": {resourceId: "spell-slot.2"}}});
  assert.match(html, /3~18 Fire \(3d6\)/u, "the damage type's lang label");
  assert.match(html, /Level 2 spell slot\b/u, "one slot, not its pool's plural name");
  assert.match(html, /<dd>[^<]*\bAction\b/u, "the economy resource's lang label");
  assert.doesNotMatch(html, /economy\.|spell-slot\.|\bfire\b/u, "no id shows");
});

test("healing read from the damage dealt reads as its share of that damage, never as an expression's type (live 9, 1d)", t => {
  const lang = JSON.parse(readFileSync(new URL("../lang/en.json", import.meta.url), "utf8"));
  const find = key => key.split(".").reduce((node, part) => node?.[part], lang);
  const format = (key, data={}) => (find(key) ?? key).replace(/\{(\w+)\}/gu, (_, name) => data[name] ?? "");
  globalThis.game = {i18n: {has: key => typeof find(key) === "string", localize: key => find(key) ?? key, format}};
  globalThis.CONFIG = {WILDPATH};
  t.after(() => { delete globalThis.game; delete globalThis.CONFIG; });
  const touch = srdItem("vampiric-touch-phbsplVampiricTo")
    .system.definition;
  const slots = {...actorSystem, pools: [{id: "spell-slot.3", label: "3rd-level slot", value: 1, max: 1}]};
  const html = renderConfigurationPreview({definition: touch, actorSystem: slots, choices: {"spell-slot": {resourceId: "spell-slot.3"}}});
  assert.match(html, /<dt>Healing<\/dt><dd>Half the Necrotic damage dealt<\/dd>/u);
  assert.doesNotMatch(html, /floor|amount|divide/u);

  // The whole amount (a vampire's Bite: no expression), of any type; a damage formula no formatter can write is left out.
  const bite = {...touch, healing: [{id: "healing-1", healingType: "healing", appliesTo: "source", amount: {damage: "all"}}],
    damage: [...touch.damage, {id: "damage-x", damageType: "fire", expression: {type: "floor", value: {type: "context", path: "x"}}}]};
  const whole = renderConfigurationPreview({definition: bite, actorSystem: slots, choices: {"spell-slot": {resourceId: "spell-slot.3"}}});
  assert.match(whole, /<dt>Damage<\/dt><dd>3d6 Necrotic<\/dd>/u);
  assert.match(whole, /<dt>Healing<\/dt><dd>The damage dealt<\/dd>/u);
  const plus = {...touch, healing: [{...touch.healing[0], amount: {damage: ["necrotic", "cold"]},
    expression: {type: "add", terms: [{type: "context", path: "amount"}, {type: "constant", value: 1}]}}]};
  const other = renderConfigurationPreview({definition: plus, actorSystem: slots, choices: {"spell-slot": {resourceId: "spell-slot.3"}}});
  assert.match(other, /<dd>Based on the Necrotic, Cold damage dealt<\/dd>/u, "any other share");
  assert.doesNotMatch(whole + other, /floor|@amount|null|Fire/u);
  // The formula grammar's own "amount / 2" (a divide rounded down, left/right aliases too) is the same half.
  for ( const expression of [{type: "divide", numerator: {type: "context", path: "amount"}, denominator: {type: "constant", value: 2}, round: "floor"},
    {type: "divide", left: {type: "context", path: "amount"}, right: {type: "constant", value: 2}, round: "floor"}] ) {
    const halfDefinition = {...touch, healing: [{...touch.healing[0], expression}]};
    const half = renderConfigurationPreview({definition: halfDefinition, actorSystem: slots, choices: {"spell-slot": {resourceId: "spell-slot.3"}}});
    assert.match(half, /<dd>Half the Necrotic damage dealt<\/dd>/u);
  }
  const upDefinition = {...touch, healing: [{...touch.healing[0], expression: {type: "divide", numerator: {type: "context", path: "amount"},
    denominator: {type: "constant", value: 2}, round: "ceil"}}]};
  const up = renderConfigurationPreview({definition: upDefinition, actorSystem: slots, choices: {"spell-slot": {resourceId: "spell-slot.3"}}});
  assert.match(up, /<dd>Based on the Necrotic damage dealt<\/dd>/u, "rounded up is not the rounded-down half");
});

test("a pick-several choice's unticked boxes (V14's FormDataExtended gives them as null) are no picks", async () => {
  const pick = {schemaVersion: 1, id: "action:pick", label: "Pick", costs: {allOf: [{capability: "action", amount: 1}]}, targeting: {type: "self"},
    configuration: [{id: "conditions", type: "select-many", label: "Conditions", options: ["blinded", "charmed", "stunned"]
      .map(value => ({id: value, value, label: value}))}]};
  const DialogV2 = {input: async () => ({"choice:conditions": ["blinded", null, null]})};
  assert.deepEqual(await promptActionConfiguration({definition: pick, actorSystem, DialogV2}), {conditions: {values: ["blinded"]}});
});

test("a choice says how many to pick, and one that need not be answered can be left at nothing", async () => {
  const definition = more => ({schemaVersion: 1, id: "action:pick", label: "Pick", costs: {allOf: [{capability: "action", amount: 1}]}, targeting: {type: "self"},
    configuration: [{id: "pick", label: "Pick", options: ["a", "b", "c"].map(value => ({id: value, value, label: value})), ...more}]});
  let shown = "";
  const ask = (more, answer) => promptActionConfiguration({definition: definition(more), actorSystem, DialogV2: {input: async ({content}) => { shown = content; return answer; }}});
  await ask({type: "select-many", required: true, max: 2}, {"choice:pick": ["a", null, null]});
  assert.match(shown, /data-min="1" data-max="2"[\s\S]*PickAtLeast[\s\S]*PickAtMost/u);
  assert.deepEqual(await ask({type: "select-one"}, {"choice:pick": ""}), {});
  assert.match(shown, /<option value="">/u);
  assert.deepEqual(await ask({type: "select-one", required: true}, {"choice:pick": "b"}), {pick: {optionId: "b"}});
  assert.doesNotMatch(shown, /<option value="">/u);
  const none = more => renderConfigurationPreview({definition: definition({type: "select-many", ...more}), actorSystem, choices: {pick: {values: more.required ? [] : ["a", "b"]}}});
  const player = {i18n: {localize: key => key}};
  assert.equal(refusalMessage({reason: none({required: true}).replace(/<[^>]+>/gu, "")}, player), "WILDPATH.REFUSAL.ChoiceMissing");
  assert.equal(refusalMessage({reason: none({max: 1}).replace(/<[^>]+>/gu, "")}, player), "WILDPATH.REFUSAL.InvalidChoice");
  // Confirm waits for the first tick.
  let ticked = 0, changed = null;
  const shut = [];
  const list = {dataset: {min: "1"}, querySelectorAll: () => ({length: ticked}), addEventListener: (_type, listener) => { changed = listener; }};
  limitTicks({querySelectorAll: () => [list], querySelector: () => ({toggleAttribute: (_name, on) => shut.push(on)})});
  ticked = 1;
  changed();
  assert.deepEqual(shut, [true, false]);
});

test("a number choice's bound written as an expression is not printed as an attribute; a plain number is (live QA round 1)", async () => {
  let shown = null;
  const DialogV2 = {input: async options => { shown = options; return null; }};
  const dice = {schemaVersion: 1, id: "action:dice", label: "Dice", costs: {allOf: [{capability: "action", amount: 1}]}, targeting: {type: "self"},
    configuration: [{id: "hit-dice", type: "number", label: "Dice", min: 1, defaultValue: 1,
      max: {type: "context", path: "choices.spell-slot.metadata.castingLevel"}}]};
  await promptActionConfiguration({definition: dice, actorSystem, DialogV2});
  assert.doesNotMatch(shown.content, /object Object/u);
  assert.doesNotMatch(shown.content, /max="/u, "a bound read from another choice is left to the authority");
  assert.match(shown.content, /min="1"/u);
  const capped = {...dice, configuration: [{...dice.configuration[0], max: 3}]};
  await promptActionConfiguration({definition: capped, actorSystem, DialogV2});
  assert.match(shown.content, /max="3"/u);
});

test("a choice another answer opens is asked in a dialog of its own, and an answer to one it closes is dropped", async () => {
  const option = (id, extra={}) => ({id, type: "option", label: id, required: true, options: ["fire", "ward"].map(value => ({id: value, value, label: value})), ...extra});
  const nested = {schemaVersion: 1, id: "action:nested", label: "Nested", costs: {allOf: []}, targeting: {type: "self"},
    configuration: [option("mode"), option("shape", {dependsOn: [{choiceId: "mode", equals: "fire"}]})]};
  const ask = async mode => {
    const shown = [];
    const DialogV2 = {input: async ({content}) => { shown.push(["mode", "shape"].filter(id => content.includes(`choice:${id}`)));
      return shown.length === 1 ? {"choice:mode": mode} : {"choice:shape": "ward"}; }};
    return [await promptActionConfiguration({definition: nested, actorSystem, DialogV2}), shown];
  };
  assert.deepEqual(await ask("fire"), [{mode: {optionId: "fire"}, shape: {optionId: "ward"}}, [["mode"], ["shape"]]]);
  assert.deepEqual(await ask("ward"), [{mode: {optionId: "ward"}}, [["mode"]]], "nothing more to ask");
  let count = 0;
  const cancel = {input: async () => (count++ ? null : {"choice:mode": "fire"})};
  assert.equal(await promptActionConfiguration({definition: nested, actorSystem, DialogV2: cancel}), null, "cancelling the second cancels the use");

  const shut = {...nested, configuration: [option("mode"), option("shape", {dependsOn: [{choiceId: "mode", selected: false}]})]};
  const both = {input: async () => ({"choice:mode": "fire", "choice:shape": "ward"})};
  assert.deepEqual(await promptActionConfiguration({definition: shut, actorSystem, DialogV2: both}), {mode: {optionId: "fire"}});
});

test("the preview counts its user's own numbers, and says what the chosen configuration would do to each target", () => {
  const bolt = {schemaVersion: 1, id: "bolt", label: "Bolt", costs: {allOf: []}, targeting: {type: "single"}, attack: {type: "ranged", statistic: "spell"},
    damage: [{id: "b", expression: {type: "dice", number: 1, faces: 10}, damageType: "fire"}]};
  const asked = [];
  const html = renderConfigurationPreview({definition: bolt, actorSystem, choices: {}, numbers: () => ({damage: 3, rolled: {damage: {modifierTotal: 3, extraComponents: []}}}),
    outcomes: (chosen, level) => { asked.push([chosen.id, level]); return [{text: "Imp & Co: 0 Fire on a hit", warning: false}, {text: "Imp: Could kill it", warning: true}]; }});
  assert.match(html, /4~13/u, "its range counts the modifier its formula shows");
  assert.match(html, /<p>Imp &amp; Co: 0 Fire on a hit<\/p><p><strong>Imp: Could kill it<\/strong><\/p>$/u);
  assert.deepEqual(asked, [["bolt", null]]);
});
