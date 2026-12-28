import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {averageOfFormula, previewAction, sampleActorSystem} from "../module/helpers/action-preview.mjs";
import {applyActionTemplate} from "../module/helpers/action-builder.mjs";

const pack = file => JSON.parse(readFileSync(new URL(`../packs/_source/actions/${file}`, import.meta.url), "utf8")).system.definition;

test("fixed dice: average damage, rounded down per dice term", () => {
  assert.equal(averageOfFormula("2d6 + 3"), 10);
  assert.equal(averageOfFormula("1d8"), 4);
  assert.equal(averageOfFormula("8d6 - 1"), 27);
  assert.equal(averageOfFormula("d4"), 2);
});

test("an attack previews a hit or a miss against the sample AC, and stops before commit", async () => {
  const hit = await previewAction(pack("melee-strike.json"), {d20: 15, target: {ac: 13, health: 30}});
  assert.equal(hit.status, "ready-to-commit", "nothing is committed");
  assert.deepEqual(hit.attacks.map(attack => [attack.total, attack.defense, attack.outcome]), [[15, 13, "hit"]]);
  assert.deepEqual(hit.changes.map(change => [change.type, change.amount, change.from, change.to]), [["damage", 4, 30, 26]]);
  assert.deepEqual(hit.payments.map(payment => payment.resource), ["economy.action"]);

  const miss = await previewAction(pack("melee-strike.json"), {d20: 5, target: {ac: 13}});
  assert.deepEqual(miss.attacks.map(attack => attack.outcome), ["miss"]);
  assert.deepEqual(miss.changes, []);

  const trip = await previewAction(pack("trip.json"), {d20: 15});
  assert.deepEqual(trip.effects.map(effect => effect.effect), ["WILDPATH.CONDITIONS.Prone"], "a condition shows as an effect");
});

test("the Rules Inspector names a resolution with no Action of its own by its event, never by its id", async t => {
  const {inspectResolution} = await import("../module/helpers/resolution-inspection.mjs");
  const saved = globalThis.game;
  t.after(() => { globalThis.game = saved; });
  globalThis.game = {i18n: {localize: key => key, format: (key, {name}) => `${key} ${name}`}};
  const named = sourceEvent => inspectResolution({resolutionId: "event-host:1", state: {id: "event-host:1", sourceEvent}}).label;
  assert.equal(named({type: "movement.transition-proposed", source: {name: "Mira"}}), "WILDPATH.REACTIONS.Event.Move Mira");
  assert.equal(named({type: "turn.started", source: {name: "Mira"}}), "WILDPATH.INSPECTOR.Reactions");
});

test("the Test tab and the Rules Inspector show a roll's kind, mode and method and each outcome in words from lang/en.json", async () => {
  const {inspectResolution} = await import("../module/helpers/resolution-inspection.mjs");
  const lang = JSON.parse(readFileSync(new URL("../lang/en.json", import.meta.url), "utf8"));
  const known = key => typeof key.split(".").reduce((node, part) => node?.[part], lang) === "string";
  const hit = await previewAction(pack("melee-strike.json"), {d20: 15, target: {ac: 13, health: 30}});
  const saved = await previewAction(pack("venom-burst.json"), {d20: 12, target: {saveBonus: 1}});
  const labels = [...hit.rolls, ...saved.rolls].flatMap(roll => [roll.kindLabel, roll.modeLabel])
    .concat(hit.attacks.map(attack => attack.outcomeLabel), saved.saves.map(save => save.outcomeLabel));
  assert.deepEqual(hit.attacks.map(attack => attack.outcomeLabel), ["WILDPATH.INSPECTOR.Outcome.hit"]);
  assert.deepEqual(saved.saves.map(save => save.outcomeLabel), ["WILDPATH.INSPECTOR.Outcome.success"]);
  assert.deepEqual(labels.filter(label => !known(label)), [], "every label is a lang key");
  // A request names itself as the chat card does (rollLabel); a reroll with none by its kind's suffix.
  const custom = (rollKind, more={}) => ({type: "custom", metadata: {rollKind, ...more}});
  const rolls = inspectResolution({state: {rollResults: [
    {rollRequest: {...custom("attack-added-die"), rollMode: "advantage"}, rollResult: {total: 3, provenance: {method: "natural"}}},
    {rollRequest: custom("rider-added-die", {labelKey: "WILDPATH.CHAT.Roll.SlotKept"}), rollResult: {total: 4}},
    {rollRequest: {type: "damage", definition: {components: [{damageType: "fire"}]}}, rollResult: {total: 9}},
    {rollRequest: {type: "damage", definition: {components: [{damageType: "fire", metadata: {subtract: true}}]}}, rollResult: {total: 2}},
    {type: "save-set-natural", roll: {total: 20}}, {type: "attack-added", roll: {total: 17}}, {type: "attack-forced-hit", roll: {total: 9}},
    {rollRequest: custom("homebrew"), rollResult: {total: 1, provenance: {method: "digital"}}}]}}).rolls;
  assert.deepEqual(rolls.map(roll => [roll.kindLabel, roll.kindType ?? null, roll.modeLabel, roll.methodLabel]), [
    ["WILDPATH.INSPECTOR.Kind.AddedDie", null, "WILDPATH.INSPECTOR.Mode.advantage", "WILDPATH.INSPECTOR.Method.natural"],
    ["WILDPATH.CHAT.Roll.SlotKept", null, "WILDPATH.INSPECTOR.Mode.normal", null],
    ["WILDPATH.CHAT.Roll.TypedDamage", "WILDPATH.DAMAGE.Fire", "WILDPATH.INSPECTOR.Mode.normal", null],
    ["WILDPATH.CHAT.Roll.LessDamage", null, "WILDPATH.INSPECTOR.Mode.normal", null],
    ["WILDPATH.INSPECTOR.Kind.SetNatural", null, null, null], ["WILDPATH.INSPECTOR.Kind.Added", null, null, null],
    ["WILDPATH.INSPECTOR.Kind.ForcedHit", null, null, null],
    ["homebrew", null, "WILDPATH.INSPECTOR.Mode.normal", "WILDPATH.INSPECTOR.Method.digital"]], "an unknown kind shows as it is");
  assert.ok(rolls.flatMap(roll => [roll.kindLabel, roll.kindType, roll.modeLabel, roll.methodLabel]).filter(label => label?.startsWith("WILDPATH.")).every(known));
});

test("the Rules Inspector names a change type, an economy resource, a pool and each payer in words, not by their ids", async () => {
  const {inspectResolution} = await import("../module/helpers/resolution-inspection.mjs");
  const lang = JSON.parse(readFileSync(new URL("../lang/en.json", import.meta.url), "utf8"));
  const known = key => typeof key.split(".").reduce((node, part) => node?.[part], lang) === "string";
  const ranger = {actorRef: "Actor.ranger", actorSystem: {pools: [{id: "favored-foe", label: "Favored Foe"}]}};
  const inspected = inspectResolution({state: {source: {actorRef: "Actor.wolf"}, targets: [{actorRef: "Actor.dragon", name: "Dragon"}],
    input: {actorSystem: {pools: [{id: "haste-extra-action", label: "Haste's extra Action"}]}, controller: ranger},
    mutationPlans: [
      {type: "durabilityDamage", target: {name: "Goblin"}, plan: {amount: 4, from: 7, to: 3}},
      {type: "durabilityAbsorption", target: {name: "Goblin"}, plan: {amount: 2, from: 3, to: 5}},
      {type: "conditionEffect", target: {name: "Goblin"}, conditionId: "prone", action: "create"},
      {type: "resourcePayment", plan: {payments: [{resourceId: "economy.action", from: 1, to: 0},
        {resourceId: "haste-extra-action", from: 1, to: 0}]}},
      {type: "resourcePayment", payerRef: "Actor.ranger", plan: {payments: [{resourceId: "favored-foe", from: 2, to: 1}]}},
      {type: "resourcePayment", payerRef: "Actor.dragon", plan: {payments: [{resourceId: "economy.reaction", from: 1, to: 0}]}},
      {type: "resourcePayment", payerRef: "Actor.stranger", plan: {payments: [{resourceId: "homebrew-points", from: 1, to: 0}]}},
      // The acting creature paying with its own ref (its own Heroic Inspiration for a reroll).
      {type: "resourcePayment", payerRef: "Actor.wolf", plan: {payments: [{resourceId: "heroic-inspiration", from: 1, to: 0}]}}]}});
  assert.deepEqual(inspected.changes.map(change => change.typeLabel), ["WILDPATH.INSPECTOR.Change.damage", "WILDPATH.INSPECTOR.Change.absorption"]);
  assert.deepEqual(inspected.effects.map(effect => effect.actionLabel), ["WILDPATH.INSPECTOR.EffectAction.create"]);
  assert.deepEqual(inspected.payments.map(payment => [payment.payerLabel, payment.resourceLabel]), [
    ["WILDPATH.INSPECTOR.Payer.Source", "WILDPATH.RESOURCES.Action"], ["WILDPATH.INSPECTOR.Payer.Source", "Haste's extra Action"],
    ["WILDPATH.INSPECTOR.Payer.Other", "Favored Foe"], ["Dragon", "WILDPATH.RESOURCES.Reaction"],
    ["WILDPATH.INSPECTOR.Payer.Other", "homebrew-points"], ["WILDPATH.INSPECTOR.Payer.Source", "heroic-inspiration"]],
    "a named creature by its name; the acting creature by its own ref too; an unknown pool as it is");
  const keys = [...inspected.changes.map(change => change.typeLabel), ...inspected.effects.map(effect => effect.actionLabel),
    ...inspected.payments.flatMap(payment => [payment.payerLabel, payment.resourceLabel])].filter(label => label.startsWith("WILDPATH."));
  assert.deepEqual(keys.filter(key => !known(key)), [], "every label is a lang key");
});

test("the Rules Inspector says what was spent of a counted resource, what an attack and its AC are made of, and its status in words", async () => {
  const {inspectResolution} = await import("../module/helpers/resolution-inspection.mjs");
  const {RESOLUTION_STATE_STATUS} = await import("../module/helpers/resolution-state.mjs");
  const lang = JSON.parse(readFileSync(new URL("../lang/en.json", import.meta.url), "utf8"));
  assert.deepEqual(Object.values(RESOLUTION_STATE_STATUS).map(status => lang.WILDPATH.INSPECTOR.Status[status] ?? status)
    .filter(word => Object.values(RESOLUTION_STATE_STATUS).includes(word)), [], "every status has a word");
  const statistic = {ability: "might", abilityModifier: 4, proficiency: 3, totalModifier: 7, source: {statistic: {applied: []}}};
  const inspected = inspectResolution({state: {status: "completed",
    rollResults: [{rollRequest: {type: "attack", definition: {dice: [{number: 1, faces: 20}], modifierTotal: 7}, metadata: {statistic}}, rollResult: {natural: 8, total: 15}}],
    results: {attackResolution: {results: [{target: {name: "Goblin"}, roll: {total: 17}, outcome: "miss", defense: {value: 19, source: {base: 17}},
      targetContext: {overrides: [{type: "defense-bonus", value: 2}, {type: "attack-bonus", value: 2}]}}]}},
    mutationPlans: [{type: "resourcePayment", plan: {payments: [
      {resourceId: "economy.action", path: "system.resources.action.spent", from: 0, to: 1},
      {resourceId: "economy.movement", path: "system.resources.movement.spent", from: 30, to: 15},
      {resourceId: "ki", path: "system.pools.0.value", from: 3, to: 2}]}}]}});
  assert.equal(inspected.statusLabel, "WILDPATH.INSPECTOR.Status.completed");
  assert.deepEqual(inspected.rolls[0].parts.map(part => part.value), ["+4", "+3"]);
  assert.deepEqual([inspected.attacks[0].against, inspected.attacks[0].defenseParts.map(part => `${part.name} ${part.value}`)],
    ["+2", ["WILDPATH.REASONS.Base 17", "WILDPATH.COVER.half +2"]]);
  assert.deepEqual(inspected.payments.map(payment => [payment.changeLabel ?? null, payment.change ?? null, payment.from, payment.to]),
    [["WILDPATH.INSPECTOR.Spent", 1, 0, 1], ["WILDPATH.INSPECTOR.Regained", 15, 30, 15], [null, null, 3, 2]], "a pool keeps what it held and holds");
  const detail = readFileSync(new URL("../templates/apps/resolution-detail.hbs", import.meta.url), "utf8");
  assert.ok(["attacks", "saves", "rolls", "changes"].map(part => detail.indexOf(`{{#if selected.${part}.length}}`))
    .every((at, index, all) => (at > 0) && (at > (all[index - 1] ?? 0))), "the outcome comes first");
});

test("the Rules Inspector names a homebrew damage type in words, as the chat card does, and a known one by its lang key", async t => {
  const {inspectResolution} = await import("../module/helpers/resolution-inspection.mjs");
  const lang = JSON.parse(readFileSync(new URL("../lang/en.json", import.meta.url), "utf8"));
  const find = key => key.split(".").reduce((node, part) => node?.[part], lang);
  globalThis.game = {i18n: {has: key => typeof find(key) === "string", localize: key => find(key) ?? key}};
  t.after(() => { delete globalThis.game; });
  const damage = damageType => ({rollRequest: {type: "damage", definition: {components: [{damageType}]}}, rollResult: {total: 5}});
  const rolls = inspectResolution({state: {rollResults: [damage("eldritch-fire"), damage("fire")]}}).rolls;
  assert.deepEqual(rolls.map(roll => roll.kindType), ["Eldritch Fire", "WILDPATH.DAMAGE.Fire"]);
});

test("a save previews half damage on a success, and full damage and its effect on a failure", async () => {
  const saved = await previewAction(pack("venom-burst.json"), {d20: 12, target: {saveBonus: 1}});
  assert.deepEqual(saved.saves.map(save => [save.total, save.dc, save.outcome]), [[13, 13, "success"]]);
  assert.deepEqual(saved.changes.map(change => change.amount), [3]);
  assert.deepEqual(saved.effects, []);
  const failed = await previewAction(pack("venom-burst.json"), {d20: 2});
  assert.deepEqual(failed.changes.map(change => change.amount), [7]);
  assert.deepEqual(failed.effects.map(effect => effect.effect), ["WILDPATH.CONDITIONS.Poisoned"]);
});

test("a builder-made Action previews: a required slot takes its first option, an area catches the target", async () => {
  const scaling = await previewAction(pack("scaling-bolt.json"));
  assert.deepEqual(scaling.payments.map(payment => payment.resource), ["spell-slot.1"]);
  assert.deepEqual(scaling.changes.map(change => change.amount), [7]);

  const burst = applyActionTemplate({}, "areaSave", {fallbackId: "action:burst"});
  const result = await previewAction(burst, {d20: 1, target: {health: 40}});
  assert.equal(result.status, "ready-to-commit");
  assert.deepEqual(result.changes.map(change => [change.amount, change.to]), [[28, 12]], "8d6 averages 28 on a failed save");
  const shield = await previewAction(applyActionTemplate({}, "reaction", {fallbackId: "action:shield"}));
  assert.deepEqual(shield.effects.map(effect => effect.effect), ["Shield"]);
  assert.deepEqual(shield.payments.map(payment => payment.resource), ["economy.reaction"]);
});

test("without a creature, the sample one attacks with the numbers the Test tab promises", async () => {
  const total = async (attack, tags=[]) => (await previewAction({...pack("melee-strike.json"), tags, attack: {type: "ranged", defenseKey: "ac", ...attack}}, {d20: 10})).attacks[0].total;
  const bolt = await previewAction(applyActionTemplate({}, "spellAttack", {fallbackId: "action:bolt"}), {d20: 10, target: {ac: 13}});
  assert.deepEqual([bolt.attacks[0].total, bolt.attacks[0].outcome], [15, "hit"], "proficiency +2, spellcasting +3");
  assert.equal(await total({statistic: "spell"}), 13, "not proficient");
  assert.equal(await total({statistic: "weapon", proficient: true}), 12);
  assert.equal(await total({statistic: "weapon", proficient: true, ability: "spellcasting"}), 15);
  assert.equal(await total({statistic: "spell", proficient: true, ability: "intellect"}), 12, "an ability of its own is 10");
  assert.equal(await total({statistic: "spell", proficient: true, fixedBonus: 7}), 17, "a fixed bonus replaces both");
  const owned = {actorSystem: sampleActorSystem(), d20: 10};
  assert.equal((await previewAction(applyActionTemplate({}, "spellAttack", {fallbackId: "action:bolt"}), owned)).attacks[0].total, 10,
    "a creature's own statistics are never filled in");
});

test("without a creature, the pools an Action's own rules grant are full; one it does not grant still fails", async () => {
  const wand = {...applyActionTemplate({}, "spellAttack", {fallbackId: "action:wand"}),
    costs: {allOf: [{capability: "action", amount: 1}, {capability: "sparks", amount: 3}]}};
  const grant = maximum => [{id: "sparks-uses", type: "GrantResource", data: {resourceId: "sparks", label: "Sparks", maximum}}];
  const status = async (ruleElements, more={}) => (await previewAction(wand, {ruleElements, ...more})).status;
  assert.equal(await status(grant(3)), "ready-to-commit");
  assert.equal(await status(grant({type: "constant", value: 7})), "ready-to-commit");
  assert.equal(await status(grant({type: "class-level", class: "wizard"})), "ready-to-commit", "one by class level covers the cost");
  assert.equal(await status(grant(2)), "failed", "fewer than it costs");
  assert.equal(await status([]), "failed", "a pool it does not grant");
  assert.equal(await status(grant(3), {actorSystem: sampleActorSystem()}), "failed", "a creature has what it has");
});

test("a contest its target may answer with either of two skills previews to its end, with the first", async () => {
  const contest = skills => previewAction({schemaVersion: 1, id: "action:trip", label: "Trip", costs: {allOf: []},
    targeting: {type: "single", required: true, count: 1}, check: {skill: "athletics", contest: {skills}},
    effects: [{id: "effect-1", type: "condition", conditionId: "prone"}]}, {d20: 15});
  for ( const skills of [["athletics"], ["athletics", "acrobatics"]] ) assert.deepEqual((await contest(skills)).notes, [], skills.join());
});
