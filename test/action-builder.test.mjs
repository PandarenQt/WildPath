import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync, readdirSync} from "node:fs";
import {ACTION_TEMPLATES, EFFECT_ENDINGS, SUMMON_BONUSES, SUMMON_ENDINGS, addBuilderRow, applyActionTemplate, builderGaps, builderIssues, builderToDefinition, definitionToBuilder,
  removeBuilderRow, withBuilderDraft} from "../module/helpers/action-builder.mjs";
import {addRule} from "../module/helpers/rule-builder.mjs";
import {giveActions} from "../module/helpers/builder-follow-ups.mjs";
import {nextRowId} from "../module/helpers/builder-rows.mjs";
import {resolveActionConfiguration} from "../module/helpers/action-configuration.mjs";
import {previewAction} from "../module/helpers/action-preview.mjs";
import {AREA_PERSISTENCE_EVENTS, normalizeActionDefinition, startsConcentration, validateActionDefinition} from "../module/helpers/action-definitions.mjs";

const folder = new URL("../packs/_source/actions/", import.meta.url);
const packDefinitions = readdirSync(folder).filter(name => name.endsWith(".json"))
  .map(file => [file, JSON.parse(readFileSync(new URL(file, folder), "utf8")).system.definition]);

/** Builder values as a submitted form sends them: rows keyed by index, read-only parts left out. */
function asForm(builder) {
  const rows = list => Object.fromEntries(list.map((row, index) => [index, row]));
  return {basics: builder.basics, costs: rows(builder.costs), range: builder.range, targets: builder.targets, area: builder.area,
    roll: builder.roll, slot: builder.slot, damage: rows(builder.damage), healing: rows(builder.healing), effects: rows(builder.effects),
    restores: rows(builder.restores), push: builder.push, reroll: builder.reroll, summon: builder.summon, teleport: builder.teleport, choices: builder.choices,
    triggers: rows(builder.triggers), sustain: builder.sustain, requires: builder.requires, ends: builder.ends, charges: builder.charges, actsFrom: builder.actsFrom,
    longUse: builder.longUse, transform: builder.transform, uses: rows(builder.uses), sequence: builder.sequence, outcome: builder.outcome, grants: builder.grants,
    picks: rows(builder.picks.map(row => ({...row, options: rows(row.options)})))};
}

/** Submit `changes` (section → fields, or rows by index) over the definition's current builder values. */
function submit(definition, changes, options={}) {
  const form = asForm(definitionToBuilder(definition));
  for ( const [section, fields] of Object.entries(changes) ) {
    for ( const [key, value] of Object.entries(fields) ) {
      if ( value && (typeof value === "object") && !Array.isArray(value) && form[section][key] ) Object.assign(form[section][key], value);
      else form[section][key] = value;
    }
  }
  return builderToDefinition(form, definition, {abilities: ["might", "agility", "fortitude", "intellect", "wits", "presence"], ...options});
}

test("an unchanged form gives back every pack definition exactly", () => {
  const initial = {schemaVersion: 1, id: "", slug: "", label: "", category: "action", tags: [], source: null, origin: null, activation: null,
    costs: {}, controllerCosts: {}, transform: null, summon: null, stabilize: false, range: null, targeting: null, area: null, attack: null,
    save: null, check: null, damage: [], healing: [], effects: [], duration: null, configuration: [], ruleElements: [], policies: {},
    metadata: {}};
  for ( const [file, definition] of [...packDefinitions, ["initial", initial]] ) {
    const result = builderToDefinition(asForm(definitionToBuilder(definition)), definition);
    assert.equal(result.changed, false, file);
    assert.equal(result.definition, definition, file);
  }
});

test("the costs section says when gear that needs attunement lets the Action be used", () => {
  const base = {schemaVersion: 1, id: "action:flare", label: "Flare", costs: {allOf: [{capability: "action", amount: 1}]}};
  const write = (definition, attunement) => builderToDefinition({...asForm(definitionToBuilder(definition)), sequence: {attunement}}, definition).definition;
  const early = write(base, "unattuned");
  assert.deepEqual([early.attunement, validateActionDefinition(early).ok, validateActionDefinition({...base, attunement: "attuned"}).ok, write(early, "attuned").attunement || ""],
    ["unattuned", true, false, ""]);
});

test("Flame Burst can be built from a blank Action with the builder alone", () => {
  let definition = applyActionTemplate({id: "", label: ""}, "custom", {fallbackId: "action:flame-burst"});
  const step = changes => {
    const result = submit(definition, changes);
    assert.deepEqual(result.errors, []);
    definition = result.definition;
  };
  step({basics: {spell: true}});
  step({range: {type: "ranged", distance: 150}});
  step({targets: {type: "area"}});
  step({area: {shape: "radial", size: 20}});
  step({roll: {kind: "save", saveAbility: "agility"}});
  definition = addBuilderRow(definition, "damage");
  step({damage: {0: {formula: "8d6", damageType: "fire"}}});
  step({roll: {onSuccess: "half"}});

  assert.equal(validateActionDefinition(definition).ok, true);
  assert.deepEqual(builderIssues(definition), []);
  const expected = applyActionTemplate({id: "action:flame-burst", label: ""}, "areaSave");
  for ( const key of ["tags", "costs", "range", "targeting", "area", "save"] ) assert.deepEqual(definition[key], expected[key], key);
  assert.deepEqual(definition.damage, [{id: "damage-1", expression: {type: "dice", number: 8, faces: 6}, damageType: "fire",
    provenance: "spell-base", saveOutcomePolicy: {failure: "full", success: "half"}}]);
});

test("a changed field is written over its stored object; what the builder does not show survives", () => {
  const stored = {...packDefinitions.find(([file]) => file === "melee-strike.json")[1]};
  stored.damage = [{...stored.damage[0], metadata: {note: "kept"}, predicate: {tagsAny: ["blade"]}}];
  const result = submit(stored, {damage: {0: {formula: "2d6 + mod(might)"}}});
  assert.deepEqual(result.errors, []);
  assert.deepEqual(result.definition.damage[0], {...stored.damage[0], expression: {type: "add", terms: [{type: "dice", number: 2, faces: 6},
    {type: "ability-modifier", ability: "might"}]}});
  assert.deepEqual(result.definition.attack, stored.attack, "an untouched section is left alone");

  const ranged = submit(stored, {range: {type: "ranged", distance: 30, long: 120}}).definition;
  assert.deepEqual(ranged.range, {type: "ranged", normal: {value: 30, unit: "ft"}, long: {value: 120, unit: "ft"}}, "reach's distance goes");

  const finesse = submit(stored, {roll: {finesse: true}}).definition;
  assert.deepEqual(finesse.attack, {...stored.attack, properties: ["finesse"]});
  assert.deepEqual(submit(finesse, {roll: {finesse: false}}).definition.attack, stored.attack, "clearing finesse removes the property list");
  const either = submit(stored, {roll: {ability: "might", abilityOr: "presence"}}).definition;
  assert.deepEqual(either.attack.ability, ["might", "presence"], "the better of two abilities");
  assert.deepEqual(submit(either, {roll: {ability: "wits"}}).definition.attack.ability, ["wits", "presence"]);
  assert.equal(submit(either, {roll: {abilityOr: ""}}).definition.attack.ability, "might");
  assert.equal("ability" in submit(either, {roll: {ability: ""}}).definition.attack, false, "Automatic stands alone");
  assert.deepEqual(["might", ["might", "wits"], ["might", "wits", "agility"]].map(ability =>
    builderGaps({...stored, attack: {...stored.attack, ability}}).includes("attack.ability")), [false, false, true]);
});

test("text the builder cannot read is an error on its field, and nothing is written", () => {
  const stored = packDefinitions.find(([file]) => file === "venom-burst.json")[1];
  const result = submit(stored, {damage: {0: {formula: "2d6 + bananas"}}, range: {distance: 45}});
  assert.equal(result.changed, false);
  assert.equal(result.definition, stored);
  assert.deepEqual(result.errors.map(error => [error.field, error.key]), [["damage.0.formula", "UnknownWord"]]);
  assert.deepEqual(submit(stored, {roll: {dc: "10 + 1d4"}}).errors.map(error => error.key), ["DiceNotAllowed"], "a DC cannot roll");
  assert.deepEqual(submit(stored, {roll: {dc: "8 + prof + mod(luck)"}}).errors.map(error => error.key), ["UnknownAbility"]);

  const dc = submit(stored, {roll: {dc: "8 + prof + mod(wits)"}}).definition.save.dc;
  assert.deepEqual(dc, {valueExpression: {type: "add", terms: [{type: "constant", value: 8}, {type: "proficiency-bonus"},
    {type: "ability-modifier", ability: "wits"}]}}, "a formula DC replaces a fixed one");
  assert.deepEqual(submit({...stored, save: {...stored.save, dc}}, {roll: {dc: "15"}}).definition.save.dc, {value: 15});
});

test("a save sets what a success does to every damage row; effects can wait for a failed save", () => {
  const stored = packDefinitions.find(([file]) => file === "venom-burst.json")[1];
  const builder = definitionToBuilder(stored);
  assert.equal(builder.roll.onSuccess, "half");
  assert.equal(builder.effects[0].onFailedSave, true);
  const none = submit(stored, {roll: {onSuccess: "none"}}).definition;
  assert.deepEqual(none.damage[0].saveOutcomePolicy, {success: "none", failure: "full"});
  assert.equal("saveOutcomePolicy" in submit(stored, {roll: {onSuccess: "full"}}).definition.damage[0], false);
  assert.equal("saveOutcomePolicy" in submit(stored, {effects: {0: {onFailedSave: false}}}).definition.effects[0], false);
});

test("an effect row can be a condition or a custom effect with a duration", () => {
  const stored = packDefinitions.find(([file]) => file === "trip.json")[1];
  const custom = submit(stored, {effects: {0: {kind: "effect", name: "Off Balance"}}}).definition;
  assert.deepEqual(custom.effects[0], {id: "trip-prone", type: "effect", name: "Off Balance", ruleElements: [], duration: {value: 1, units: "rounds"}});
  const timed = submit(custom, {effects: {0: {durationValue: 1, durationUnits: "turns", expiry: "turnStart"}}}).definition;
  assert.deepEqual(timed.effects[0].duration, {value: 1, units: "turns", expiry: "turnStart"});
  assert.equal(validateActionDefinition(timed).ok, true);
  const back = submit(timed, {effects: {0: {kind: "condition", conditionId: "restrained"}}}).definition;
  assert.deepEqual(back.effects[0], {id: "trip-prone", type: "condition", conditionId: "restrained"});
});

test("a row of a kind the builder does not show (an item row) is kept as written when the sheet submits", () => {
  const stored = packDefinitions.find(([file]) => file === "trip.json")[1];
  const row = {id: "destroyed", type: "item", item: "granting", outcome: "destroy", appliesTo: "source"};
  const withItem = {...stored, effects: [...stored.effects, row]};
  // The browser picks the first kind it can show, "condition", for a kind its select lacks.
  const result = submit(withItem, {effects: {1: {kind: "condition", conditionId: "prone", concentration: true}}}).definition;
  assert.deepEqual(result.effects[1], row);
});

test("parts only Advanced can edit stay read-only, and their data is kept", () => {
  const stored = packDefinitions.find(([file]) => file === "scaling-bolt.json")[1];
  const alternatives = {...stored, costs: {allOf: [{capability: "action", amount: 1, scaling: {per: "level"}}]},
    damage: [{...stored.damage[0], expression: {type: "context", path: "castLevel"}}]};
  const builder = definitionToBuilder(alternatives);
  assert.equal(builder.costsReadOnly, true);
  assert.equal(builder.damage[0].formulaReadOnly, true);
  const form = asForm(builder);
  delete form.damage[0].formula;
  form.damage[0].damageType = "cold";
  const result = builderToDefinition(form, alternatives);
  assert.deepEqual(result.definition.damage[0], {...alternatives.damage[0], damageType: "cold"});
  assert.deepEqual(result.definition.costs, alternatives.costs);
});

test("an Action that takes a minute or longer says so in the Builder, and an empty time clears it", () => {
  const bell = {schemaVersion: 1, id: "action:toll", label: "Toll", costs: {allOf: []}};
  assert.equal(submit(bell, {}).changed, false, "nothing written for an ordinary Action");
  const long = submit(bell, {longUse: {value: "10", units: "minutes"}}).definition;
  assert.deepEqual(long.longUse, {value: 10, units: "minutes"});
  assert.deepEqual([validateActionDefinition(long).ok, builderGaps(long)], [true, []]);
  assert.equal(submit(long, {longUse: {value: ""}}).definition.longUse, null);
  const wrong = builderIssues({...long, longUse: {value: 10, units: "rounds"}});
  assert.deepEqual(wrong.map(issue => [issue.level, issue.section]), [["error", "costs"]]);
});

test("templates are valid Actions, rows are added with valid defaults, and issues name their section", () => {
  for ( const key of Object.keys(ACTION_TEMPLATES) ) {
    const definition = applyActionTemplate({}, key, {fallbackId: `action:${key}`});
    assert.equal(validateActionDefinition(definition).ok, true, key);
    assert.deepEqual(builderIssues(definition).filter(issue => issue.level === "error"), [], key);
  }
  assert.equal(nextRowId([{id: "damage-1"}, {id: "damage-3"}], "damage"), "damage-4");
  assert.equal(nextRowId([{id: "damage-3"}], "damage"), "damage-2");

  const venom = packDefinitions.find(([file]) => file === "venom-burst.json")[1];
  const added = addBuilderRow(venom, "damage");
  assert.deepEqual(added.damage[1], {id: "damage-2", expression: {type: "dice", number: 1, faces: 6}, damageType: "poison",
    provenance: "additional", saveOutcomePolicy: {success: "half", failure: "full"}});
  assert.deepEqual(addBuilderRow(venom, "effects").effects[1], {id: "effect-2", type: "condition", conditionId: "prone", saveOutcomePolicy: "failure"});
  assert.deepEqual(removeBuilderRow(added, "damage", 0).damage.map(row => row.id), ["damage-2"]);
  assert.deepEqual(addBuilderRow({costs: {}}, "costs").costs, {allOf: [{capability: "action", amount: 1}]});
  assert.equal(validateActionDefinition(added).ok, true);

  const issues = builderIssues({schemaVersion: 1, id: "a", damage: [{id: "x", expression: {type: "constant", value: 1}, damageType: "fire!"}]});
  assert.deepEqual(issues.map(issue => [issue.level, issue.section, issue.key ?? issue.path]), [["error", "damage", "damage.0.damageType"],
    ["warning", "targets", "NoTargets"]]);
});

test("a spell slot level and its upcast dice scale the first damage row through the engine's own preview", async () => {
  const {createResolvedActionPreview} = await import("../module/helpers/action-configuration.mjs");
  const stored = packDefinitions.find(([file]) => file === "venom-burst.json")[1];
  const result = submit(stored, {slot: {level: 3, upcast: "1d6"}});
  assert.deepEqual(result.errors, []);
  const choice = result.definition.configuration[0];
  assert.deepEqual(choice.cost.anyOf.map(branch => branch[0].capability), [3, 4, 5, 6, 7, 8, 9].map(level => `spell-slot.${level}`));
  assert.deepEqual(choice.effects, [{type: "scaleDamage", levelChoiceId: "spell-slot", baseLevel: 3, componentIds: ["venom"],
    dice: {number: 1, faces: 6}}]);
  assert.equal(validateActionDefinition(result.definition).ok, true);
  const preview = createResolvedActionPreview({definition: result.definition, choices: {"spell-slot": {resourceId: "spell-slot.5"}},
    actorSystem: {resources: {action: {value: 1, max: 1}}, pools: [{id: "spell-slot.5", label: "5th", value: 1, max: 1}]}});
  assert.equal(preview.ok, true);
  assert.equal(preview.preview.damageExpressions[0].formula, "4d6", "two levels above the 3rd add 2d6");

  // Foundry stores `{"spell-slot.3": 3}` nested; the builder reads both, and an unchanged form writes nothing.
  const nested = {...result.definition, configuration: [{...choice, levelByResourceId: {"spell-slot": {3: 3, 4: 4, 5: 5, 6: 6, 7: 7, 8: 8, 9: 9}}}]};
  assert.deepEqual(definitionToBuilder(nested).slot, {level: 3, fixed: null, upcast: "1d6", healing: "", targets: null, area: null, push: null});
  assert.equal(builderToDefinition(asForm(definitionToBuilder(nested)), nested).changed, false);

  assert.deepEqual(submit(result.definition, {slot: {upcast: "1d6 + 1"}}).errors.map(error => error.key), ["DiceOnly"]);
  assert.deepEqual(submit(result.definition, {slot: {level: ""}}).definition.configuration, [], "no slot removes the choice");
  const scaling = packDefinitions.find(([file]) => file === "scaling-bolt.json")[1];
  assert.deepEqual(definitionToBuilder(scaling).slot, {level: 1, fixed: null, upcast: "1d6", healing: "", targets: null, area: null, push: null});
});

test("an upcast that adds a flat amount per level has no field: read-only, a gap, and kept on submit", () => {
  const stored = packDefinitions.find(([file]) => file === "venom-burst.json")[1];
  const built = submit(stored, {slot: {level: 3, upcast: "1d6"}}).definition;
  const flat = {...built, configuration: [{...built.configuration[0], effects: [{...built.configuration[0].effects[0], bonus: 2}]}]};
  assert.equal(definitionToBuilder(flat).upcastReadOnly, true);
  assert.ok(builderGaps(flat).includes("configuration.upcast"));
  assert.deepEqual(submit(flat, {slot: {upcast: "2d6"}}).definition.configuration[0].effects, flat.configuration[0].effects, "its bonus kept");
  assert.equal(builderGaps(built).includes("configuration.upcast"), false, "dice alone stay the Builder's");
});

test("a choice listed from what its user carries is no pick of the Builder's: a gap, which its sheet says", () => {
  const stored = packDefinitions.find(([file]) => file === "venom-burst.json")[1];
  const asks = {...stored, configuration: [{id: "item", type: "select-one", label: "Item", required: true, options: [], optionsFrom: {type: "gear", kinds: ["ammunition"]}}]};
  assert.deepEqual([builderGaps(asks).includes("configuration"), builderGaps(stored).includes("configuration")], [true, false]);
});

test("the Proficient checkbox adds or removes the attack's proficiency; attack templates start proficient", () => {
  const melee = applyActionTemplate({}, "melee", {fallbackId: "action:melee"});
  assert.equal(melee.attack.proficient, true);
  assert.equal(definitionToBuilder(melee).roll.proficient, true);
  const off = submit(melee, {roll: {proficient: false}}).definition;
  assert.equal("proficient" in off.attack, false);
  assert.equal(submit(off, {roll: {proficient: true}}).definition.attack.proficient, true);
});

test("which Actions' summons it dismisses is a field, kept by an unchanged form", () => {
  const still = {schemaVersion: 1, id: "action:still", label: "Still", targeting: {type: "self"}, range: {type: "self"}, ends: {summons: true, summonedBy: ["id:action:lantern"]}};
  assert.deepEqual(builderGaps(still), []);
  assert.deepEqual(submit(still, {}).definition.ends, still.ends);
  assert.deepEqual(submit(still, {ends: {summonedBy: "id:action:bell, spell:gong"}}).definition.ends, {summons: true, summonedBy: ["id:action:bell", "spell:gong"]});
});

test("an unchanged form gives back every converted SRD Action exactly, a creature's own too", () => {
  const definitions = ["srd-items", "srd-classes", "srd-creatures"].flatMap(pack => {
    const folder = new URL(`../packs/_source/${pack}/`, import.meta.url);
    return readdirSync(folder).filter(name => name.endsWith(".json")).flatMap(file => {
      const document = JSON.parse(readFileSync(new URL(file, folder), "utf8"));
      return [document, ...(document.items ?? [])].filter(({type}) => type === "action").map(({name, system}) => [`${file}: ${name}`, system.definition]);
    });
  });
  assert.ok(definitions.length > 2500);
  for ( const [file, definition] of definitions ) {
    const result = builderToDefinition(asForm(definitionToBuilder(definition)), definition);
    assert.equal(result.changed, false, file);
  }
});

test("what the sheet's selects post for a skill-only check and a Cube changes nothing (no data loss)", () => {
  const chain = {schemaVersion: 1, id: "action:chain-burst", label: "Chain", costs: {allOf: [{capability: "action", amount: 1}]},
    targeting: {type: "self"}, check: {skill: "athletics", dc: {value: 20}}};
  // The check's ability select shows its blank "the skill's own" option, which posts "".
  const burst = submit(chain, {roll: {checkAbility: "", checkSkill: "athletics"}});
  assert.equal(burst.definition.check.ability, undefined, "no ability written into a skill-only check");
  const named = {...chain, check: {ability: "might", skill: "athletics", dc: {value: 20}}};
  assert.equal(submit(named, {roll: {checkAbility: ""}}).definition.check.ability, undefined,
    "choosing \"the skill's own\" clears a named ability");
  const picked = submit(chain, {roll: {checkAbility: "agility", checkSkill: "", checkTool: "thief"}}).definition;
  assert.deepEqual(picked.check, {ability: "agility", tool: "thief", dc: {value: 20}});
  assert.equal(submit(picked, {roll: {checkTool: ""}}).definition.check.tool, undefined);
  const web = {schemaVersion: 1, id: "action:web", label: "Web", costs: {allOf: [{capability: "action", amount: 1}]},
    targeting: {type: "area"}, area: {shape: "cube", size: {value: 20, unit: "ft"}}};
  const renamed = submit(web, {basics: {label: "Webbing"}, area: {shape: "cube"}});
  assert.equal(renamed.definition.area.shape, "cube", "renaming a Cube keeps its shape");
});

test("the Builder edits Magical, a weapon's kind and mastery, and an effect's concentration; builderGaps names the rest", () => {
  const sword = {schemaVersion: 1, id: "action:longsword", label: "Longsword", tags: ["magical"], costs: {allOf: [{capability: "action", amount: 1}]},
    range: {type: "reach", distance: {value: 5, unit: "ft"}}, targeting: {type: "single", required: true, count: 1},
    attack: {type: "melee", statistic: "weapon", defenseKey: "ac", proficient: true, weapon: {category: "martial", base: "longsword", mastery: "sap"}},
    damage: [{id: "weapon", expression: {type: "dice", number: 1, faces: 8}, damageType: "slashing", provenance: "weapon-base"}],
    effects: [{id: "bane", type: "condition", conditionId: "frightened", concentration: true}]};
  assert.deepEqual(builderGaps(sword), [], "the whole Action can be rebuilt in the Builder");
  assert.deepEqual(builderGaps({...sword, slug: "", category: "action", source: null, controllerCosts: {}, ruleElements: [], stabilize: false}), [],
    "the data model's defaults are nothing to rebuild");
  const changed = submit(sword, {basics: {magical: false}, roll: {mastery: "vex", weaponBase: "Longsword"}, effects: {0: {concentration: false}}});
  assert.deepEqual(changed.definition.tags, []);
  assert.deepEqual(changed.definition.attack.weapon, {category: "martial", base: "longsword", mastery: "vex"});
  assert.equal(changed.definition.effects[0].concentration, undefined);
  assert.deepEqual(submit(sword, {roll: {weaponCategory: "", weaponBase: "", mastery: ""}}).definition.attack.weapon, undefined);
  const advanced = {...sword, costs: {anyOf: [[{capability: "action", amount: 1}], [{capability: "bonus-action", amount: 1}]]},
    summon: {actorRef: "Actor.x", count: 1}, effects: [{id: "e", type: "effect", name: "Hex", endsWhen: {when: "statusEnds", status: "raging"},
      ruleElements: [{id: "r", type: "ExtraAttack", data: {}}]}]};
  assert.deepEqual(builderGaps(advanced), ["effects.endsWhen", "effects.ruleElements.ExtraAttack"]);
});

test("a save changed to an attack, a check or no roll leaves no effect waiting for it: the Action still works", async () => {
  const debuff = applyActionTemplate({id: "action:hex"}, "debuff");
  for ( const kind of ["attack", "check", "none"] ) {
    const {definition, errors} = submit(debuff, {roll: {kind}});
    assert.deepEqual(errors, []);
    assert.equal("saveOutcomePolicy" in definition.effects[0], false, kind);
    assert.equal((await previewAction(definition, {})).status, "ready-to-commit", kind);
  }
  const burn = submit(applyActionTemplate({id: "action:burn"}, "save"), {roll: {kind: "attack"}}).definition;
  assert.equal("saveOutcomePolicy" in burn.damage[0], false);
  assert.equal(submit(debuff, {roll: {saveAbility: "might"}}).definition.effects[0].saveOutcomePolicy, "failure", "still a save");
});

test("a summon that is no UUID, a misplaced toggle and a pool its creature lacks are named in plain words", () => {
  const keys = (definition, options) => builderIssues({id: "a", costs: {}, ...definition}, options).map(({section, key, data}) => [section, key, data?.pool]);
  assert.deepEqual(keys({summon: {actorRef: "goblin"}}), [["summon", "NoCreature", undefined]]);
  for ( const actorRef of ["Actor.abc", "Compendium.wildpath.srd-creatures.Actor.abc", "Scene.a.Token.b.Actor.c"] ) assert.deepEqual(keys({summon: {actorRef}}), []);
  const debuff = applyActionTemplate({id: "a"}, "debuff");
  assert.deepEqual(keys({...debuff, effects: [{...debuff.effects[0], toggle: true}]}), [["effects", "Toggle", undefined]]);
  const claw = {costs: {anyOf: [[{capability: "claws", amount: 1}], [{capability: "action", amount: 1}, {capability: "spell-slot.2", amount: 1}]]},
    restores: [{resourceId: "clows", amount: 2}]};
  assert.deepEqual(keys(claw, {pools: ["claws"]}), [["restores", "UnknownPool", "clows"]]);
  assert.deepEqual(keys(claw, {pools: ["clows"]}), [["costs", "UnknownPool", "claws"]]);
  assert.deepEqual(keys(claw), [], "in no creature's hands, any pool may be there later");
});

test("a monster's Multiattack is built in the Builder: ways to pay by option, and the pools it refills", () => {
  const tentacle = {schemaVersion: 1, id: "action:tentacle", label: "Tentacle",
    costs: {anyOf: [[{capability: "multiattack-tentacle", amount: 1}], [{capability: "action", amount: 1}]]}};
  const view = definitionToBuilder(tentacle);
  assert.equal(view.costOptions, true);
  assert.deepEqual(view.costs.map(row => [row.capability, row.option]), [["multiattack-tentacle", 1], ["action", 2]]);
  assert.equal(submit(tentacle, {}).changed, false);
  assert.deepEqual(builderGaps(tentacle), []);
  // Paying with the Action also spends a use of Dominate Mind: a second row of option 2.
  const paired = submit(tentacle, {costs: {2: {capability: "dominate-mind", amount: 1, option: 2}}});
  assert.deepEqual(paired.definition.costs, {anyOf: [[{capability: "multiattack-tentacle", amount: 1}],
    [{capability: "action", amount: 1}, {capability: "dominate-mind", amount: 1}]]});
  assert.deepEqual(submit(tentacle, {costs: {1: {option: 1}}}).definition.costs,
    {allOf: [{capability: "multiattack-tentacle", amount: 1}, {capability: "action", amount: 1}]}, "one option is paid whole");
  const plain = {schemaVersion: 1, id: "action:bite", label: "Bite", costs: {allOf: [{capability: "action", amount: 1}]}};
  const alternative = addBuilderRow(plain, "costs", {alternative: true});
  assert.deepEqual(alternative.costs, {anyOf: [[{capability: "action", amount: 1}], [{capability: "action", amount: 1}]]});
  assert.deepEqual(removeBuilderRow(tentacle, "costs", 1).costs, {allOf: [{capability: "multiattack-tentacle", amount: 1}]});

  const multiattack = {schemaVersion: 1, id: "action:multiattack", label: "Multiattack", costs: {allOf: [{capability: "action", amount: 1}]},
    restores: [{resourceId: "multiattack-tentacle", amount: 2}]};
  assert.deepEqual(definitionToBuilder(multiattack).restores, [{resourceId: "multiattack-tentacle", amount: 2, amountReadOnly: false, refuseWhenFull: false}]);
  assert.deepEqual(builderGaps(multiattack), []);
  const more = submit(multiattack, {restores: {0: {amount: "3"}}});
  assert.deepEqual(more.definition.restores, [{resourceId: "multiattack-tentacle", amount: 3}]);
  const added = addBuilderRow(multiattack, "restores");
  assert.equal(validateActionDefinition(added).ok, true, "a new refill row is valid");
  assert.deepEqual(removeBuilderRow(added, "restores", 0).restores, [{resourceId: "uses", amount: 1}]);
  assert.deepEqual(normalizeActionDefinition(paired.definition).costs.anyOf.length, 2);
});

test("push or pull, a cylinder's height and \"up to N targets\" are Builder fields", () => {
  const harpoon = {schemaVersion: 1, id: "action:harpoon", label: "Harpoon", costs: {allOf: [{capability: "action", amount: 1}]},
    targeting: {type: "multiple", required: true, count: 3, refinementPolicy: {minSelections: 1}},
    area: {shape: "radial", size: {value: 10, unit: "ft"}, height: {value: 40, unit: "ft"}},
    push: {distance: 25, toward: true, maxSize: "huge"}};
  assert.deepEqual(builderGaps(harpoon), []);
  const view = definitionToBuilder(harpoon);
  assert.deepEqual([view.targets.atLeast, view.area.height, view.push], [1, 40, {distance: 25, toward: true, maxSize: "huge", onSuccess: false, fromArea: false, half: false, self: false, success: null, failedBy: null, failedDistance: null, up: null}]);
  assert.equal(submit(harpoon, {}).changed, false);
  const changed = submit(harpoon, {push: {toward: false, maxSize: "", onSuccess: true}, area: {height: ""}, targets: {atLeast: ""}});
  assert.deepEqual(changed.definition.push, {distance: 25, on: "success"});
  assert.equal(changed.definition.area.height, undefined);
  assert.equal(changed.definition.targeting.refinementPolicy, undefined);
  assert.equal(submit(harpoon, {push: {distance: ""}}).definition.push, null, "no distance: no push");
  // What the form has no field for stays as written.
  const slam = {distance: 20, from: "nearest", impact: {expression: {type: "dice", number: 1, faces: 6}, damageType: "bludgeoning", per: 5}};
  assert.deepEqual(submit({...harpoon, push: slam}, {push: {distance: 15}}).definition.push, {...slam, distance: 15});
  const edge = {...harpoon, save: {ability: "agility", dc: {value: 15}}, push: {out: true}};
  assert.deepEqual(builderGaps(edge), ["push.out"]);
  assert.deepEqual(submit(edge, {push: {onSuccess: true, maxSize: "large"}}).definition.push, {out: true, maxSize: "large", on: "success"},
    "a push out of its area has no distance and is kept");
});

test("a summon's creatures, count, rounds and concentration are Builder fields; a copy of its target stays Advanced", () => {
  const familiar = {schemaVersion: 1, id: "action:find-familiar", label: "Find Familiar", costs: {allOf: [{capability: "action", amount: 1}]},
    summon: {actorRef: "Compendium.wildpath.srd-creatures.Actor.owl", count: 1, rounds: 600, spellLevel: 1}};
  assert.deepEqual(builderGaps(familiar), []);
  assert.equal(submit(familiar, {}).changed, false);
  const changed = submit(familiar, {summon: {count: "3", rounds: "", concentration: true}});
  assert.deepEqual(changed.definition.summon, {actorRef: "Compendium.wildpath.srd-creatures.Actor.owl", count: 3, spellLevel: 1, concentration: true});
  assert.equal(submit(familiar, {summon: {creatures: []}}).definition.summon, null, "no creature: no summon");
  // Its rounds may be a formula, one the field can't show kept until something is typed there.
  const rolled = submit(familiar, {summon: {rounds: "1d4 + 1"}}).definition;
  assert.deepEqual([typeof rolled.summon.rounds, definitionToBuilder(rolled).summon.rounds, builderGaps(rolled)], ["object", "1d4 + 1", []]);
  assert.equal("rounds" in submit(rolled, {summon: {rounds: ""}}).definition.summon, false);
  assert.deepEqual(submit(familiar, {summon: {rounds: "1d"}}).errors.map(({field}) => field), ["summon.rounds"]);
  const byLevel = {...familiar, summon: {...familiar.summon, rounds: {type: "multiply", terms: [10, {type: "context", path: "targets"}]}}};
  assert.deepEqual(builderGaps(byLevel), ["summon.rounds"]);
  assert.deepEqual(submit(byLevel, {summon: {count: "2", rounds: ""}}).definition.summon.rounds, byLevel.summon.rounds);
  // A search among creatures decides it, or a die: the list is Advanced's, the rest is not.
  const chosen = {...familiar, summon: {choiceId: "form", count: 1}, configuration: [{id: "form", type: "option", options: [], optionsFrom: {creatures: true}}]};
  assert.equal(definitionToBuilder(chosen).summonedReadOnly, true);
  assert.deepEqual(submit(chosen, {summon: {creatures: ["x"], concentration: true}}).definition.summon, {...chosen.summon, concentration: true}, "a read-only list is never written");
  assert.deepEqual(builderGaps(chosen), ["configuration", "summon.choiceId"]);
  // A copy of its target has no creature to type: Advanced only, never given an actorRef beside it.
  const copy = {...familiar, summon: {copyTarget: true}};
  assert.equal(definitionToBuilder(copy).summonReadOnly, true);
  assert.deepEqual(submit(copy, {summon: {creatures: ["x"]}}).definition.summon, copy.summon);
});

test("a summon chosen when used: several creatures, how many by the spell's level, its turn, its endings and its numbers", () => {
  const [owl, bat, cat] = ["Compendium.wildpath.srd-creatures.Actor.owl", "Compendium.wildpath.srd-creatures.Actor.bat", "Actor.cat"];
  const both = built(invented(), {summon: {creatures: [owl, bat], count: "castlevel - 1", rounds: "10 * castlevel"}});
  assert.deepEqual(both.configuration, [{id: "summon-creature", type: "select-one", label: "WILDPATH.BUILDER.Summon.Choice", required: true, options: [{id: owl, label: owl}, {id: bat, label: bat}]}]);
  const count = {type: "subtract", terms: [{type: "context", path: "castLevel"}, {type: "constant", value: 1}]};
  assert.deepEqual([both.summon.choiceId, both.summon.count, both.summon.counts, "actorRef" in both.summon],
    ["summon-creature", 1, [{actorRef: owl, count}, {actorRef: bat, count}], false]);
  assert.deepEqual(definitionToBuilder(both).summon.rounds, "10 * castlevel");
  // One more creature comes in the same number; one less takes its number along; a plain number is everyone's.
  assert.deepEqual(built(both, {summon: {creatures: [owl, bat, cat]}}).summon.counts.map(({actorRef}) => actorRef), [owl, bat, cat]);
  assert.deepEqual(built(both, {summon: {creatures: [bat]}}).summon.counts, [{actorRef: bat, count}]);
  const three = built(both, {summon: {count: "3"}}).summon;
  assert.deepEqual([three.count, "counts" in three], [3, false]);
  assert.deepEqual(submit(both, {summon: {count: "1d4"}}).errors.map(({field, key}) => [field, key]), [["summon.count", "DiceNotAllowed"]]);
  // Each its own number: kept, and Advanced only, while a creature is added.
  const uneven = {...both, summon: {...both.summon, counts: [{actorRef: owl, count: 4}, {actorRef: bat, count: 1}]}};
  assert.deepEqual([builderGaps(uneven), submit(uneven, {}).changed, submit(uneven, {summon: {creatures: [owl]}}).definition.summon.counts], [["summon.counts"], false, [{actorRef: owl, count: 4}]]);
  // No creature is no summon, and no choice of one.
  const none = built(both, {summon: {creatures: []}});
  assert.deepEqual([none.summon, none.configuration], [null, []]);

  const full = built(invented(), {summon: {creatures: [owl], initiative: "summoner", commanded: true, uncontrolled: true, leavesAtDeath: true, limit: "1", matchAttacks: true,
    ends: ["damaged"], far: "120", placeFar: "", fades: "10", hp: "5 * castlevel", attackDamage: "1d4 + spellmod"}});
  const {bonuses, ...rest} = full.summon;
  assert.deepEqual(rest, {actorRef: owl, count: 1, initiative: "summoner", controllerCosts: {allOf: [{capability: "bonus-action", amount: 1}]}, uncontrolled: true, leavesAtDeath: true,
    limit: 1, fades: 10, match: {attacks: true}, endsWhen: ["damaged", {when: "sourceFar", feet: 120}]});
  assert.deepEqual(Object.keys(bonuses), ["hp", "attackDamage"]);
  const bare = built(full, {summon: {initiative: "", commanded: false, uncontrolled: false, leavesAtDeath: false, limit: "", matchAttacks: false, ends: [], far: "", fades: "", hp: "", attackDamage: ""}});
  assert.deepEqual(bare.summon, {actorRef: owl, count: 1});
  // What each creature has is rule rows; a stored ending with more to it, and a fixed save DC, are kept.
  const hardy = built({...full, summon: {...full.summon, rules: addRule([], "bonus")}}, {summon: {rules: {0: {amount: "2"}}}});
  assert.deepEqual(hardy.summon.rules.map(({type, data}) => [type, data.value]), [["Modifier", 2]]);
  const odd = {...full, summon: {...full.summon, endsWhen: {when: "sourceFar"}, match: {saves: 15}, controllerCosts: {allOf: [{capability: "action", amount: 1}]}}};
  assert.deepEqual(builderGaps(odd), ["summon.controllerCosts", "summon.endsWhen", "summon.match.saves"]);
  assert.deepEqual(submit(odd, {summon: {ends: ["damaged"], far: "5", leavesAtDeath: false}}).definition.summon.endsWhen, odd.summon.endsWhen);
});

test("the Builder edits a damage row's type chosen when used, and \"apply one of these effects\"; grouped options are a choice row", () => {
  const breath = {schemaVersion: 1, id: "action:breath", label: "Breath", costs: {allOf: [{capability: "action", amount: 1}]},
    targeting: {type: "area"}, area: {shape: "cone", size: {value: 15, unit: "ft"}}, save: {ability: "agility", dc: {value: 13}},
    damage: [{id: "damage-1", expression: {type: "dice", number: 2, faces: 10}, damageType: "acid", provenance: "additional",
      saveOutcomePolicy: {success: "half", failure: "full"}}],
    configuration: [{id: "damage-type-1", type: "damage-type", label: "Damage type", required: true, allowedDamageTypes: ["acid", "cold", "fire"],
      effects: [{type: "replaceDamageType", componentIds: ["damage-1"], damageTypeChoiceId: "damage-type-1"}]}]};
  assert.deepEqual(builderGaps(breath), []);
  assert.equal(definitionToBuilder(breath).damage[0].chooseFrom, "acid, cold, fire");
  assert.equal(submit(breath, {}).changed, false);
  assert.deepEqual(submit(breath, {damage: {0: {chooseFrom: "fire, cold"}}}).definition.configuration[0].allowedDamageTypes, ["fire", "cold"]);
  assert.deepEqual(submit(breath, {damage: {0: {chooseFrom: ""}}}).definition.configuration, [], "one fixed type: no choice");

  const blindness = {schemaVersion: 1, id: "action:bd", label: "Blindness/Deafness", costs: {allOf: [{capability: "action", amount: 1}]},
    targeting: {type: "single", required: true, count: 1}, save: {ability: "fortitude", dc: {value: 13}},
    effects: [{id: "effect-1", type: "condition", conditionId: "blinded", saveOutcomePolicy: "failure"},
      {id: "effect-2", type: "condition", conditionId: "deafened", saveOutcomePolicy: "failure"}],
    configuration: [{id: "effect-choice", type: "option", label: "Effect", required: true,
      options: [{id: "effect-option-1", label: "Blindness", value: "effect-option-1"}, {id: "effect-option-2", label: "Deafness", value: "effect-option-2"}],
      effects: [{type: "keepEffect", effectIds: ["effect-1", "effect-2"], keep: {"effect-option-1": ["effect-1"], "effect-option-2": ["effect-2"]}}]}]};
  assert.deepEqual(builderGaps(blindness), []);
  assert.equal(definitionToBuilder(blindness).choices.effectMode, "user");
  assert.deepEqual(submit(blindness, {choices: {effectMode: "all"}}).definition.configuration, []);
  const added = addBuilderRow(blindness, "effects", {conditions: ["prone"]});
  assert.deepEqual(added.configuration[0].options.map(option => option.label), ["Blindness", "Deafness", "prone"],
    "a new effect joins the choice; the others keep their labels");
  const plain = {...blindness, configuration: []};
  assert.deepEqual(submit(plain, {choices: {effectMode: "user"}}).definition.configuration[0].options.map(option => option.label),
    ["blinded", "deafened"]);

  const word = {...blindness, configuration: [{...blindness.configuration[0],
    effects: [{type: "keepEffect", effectIds: ["effect-1", "effect-2"], keep: {"effect-option-1": ["effect-1", "effect-2"], "effect-option-2": []}}]}]};
  assert.equal(definitionToBuilder(word).effectChoiceReadOnly, true);
  assert.deepEqual([builderGaps(word), definitionToBuilder(word).picks[0].options.map(({parts}) => parts)], [[], [["effect-1", "effect-2"], []]], "a choice row shows it");
  assert.deepEqual(submit(word, {choices: {effectMode: "all"}}).definition.configuration, word.configuration, "read-only: kept");

  // One its dice choose (Prismatic Spray's rays) looks simple, one effect an option, but is shown read-only and kept whole.
  const rolled = {...blindness, draw: {choiceId: "effect-choice", formula: "1d2", perTarget: true}, configuration: [{...blindness.configuration[0],
    options: blindness.configuration[0].options.map((option, index) => ({...option, range: [index + 1, index + 1]}))}]};
  assert.equal(definitionToBuilder(rolled).effectChoiceReadOnly, true);
  assert.deepEqual(submit(rolled, {choices: {effectMode: "all"}}).definition.configuration, rolled.configuration, "read-only: kept");
  assert.deepEqual(addBuilderRow(rolled, "effects", {conditions: ["prone"]}).configuration, rolled.configuration, "not rebuilt without its ranges");
  // One about two of three effects: the third always applies, so an edit never sweeps it into the choice.
  const partly = {...blindness, effects: [...blindness.effects, {id: "effect-3", type: "condition", conditionId: "prone"}]};
  assert.equal(definitionToBuilder(partly).effectChoiceReadOnly, true);
  assert.deepEqual(submit(partly, {effects: {2: {conditionId: "poisoned"}}}).definition.configuration, partly.configuration);
});

test("a die may pick the effect: one number each, kept as rows come and go, and rolled as the Action is used", async () => {
  const potion = {schemaVersion: 1, id: "action:chaos", label: "Potion of Chaos", costs: {allOf: [{capability: "bonus-action", amount: 1}]},
    range: {type: "self"}, targeting: {type: "self"}, effects: ["invisible", "poisoned", "blinded", "frightened"].map((conditionId, index) =>
      ({id: `effect-${index + 1}`, type: "condition", conditionId}))};
  const valid = definition => { assert.deepEqual(validateActionDefinition(definition).errors ?? [], []); return definition; };
  const ranges = definition => definition.configuration[0].options.map(option => option.range);
  const dice = valid(submit(potion, {choices: {effectMode: "dice"}}).definition);
  assert.deepEqual(dice.draw, {choiceId: "effect-choice", formula: "1d4"});
  assert.deepEqual(ranges(dice), [[1, 1], [2, 2], [3, 3], [4, 4]]);
  assert.deepEqual([definitionToBuilder(dice).choices.effectMode, definitionToBuilder(dice).effectChoiceReadOnly, builderGaps(dice)], ["dice", false, []]);
  assert.equal(submit(dice, {}).changed, false);
  // The preview's d4 shows its average, 2.
  const {rolls, effects} = await previewAction(dice);
  assert.deepEqual([rolls.map(roll => [roll.kind, roll.formula, roll.total]), effects.map(entry => entry.effect)],
    [[["draw", "1d4", 2]], ["WILDPATH.CONDITIONS.Poisoned"]]);

  const five = valid(addBuilderRow(dice, "effects", {conditions: ["prone"]}));
  assert.deepEqual([five.draw.formula, ranges(five).at(-1)], ["1d5", [5, 5]]);
  const three = valid(removeBuilderRow(dice, "effects", 0));
  assert.deepEqual([three.draw.formula, ranges(three), three.configuration[0].options[0].label], ["1d3", [[1, 1], [2, 2], [3, 3]], "poisoned"]);
  const one = valid([0, 0, 0].reduce(definition => removeBuilderRow(definition, "effects", 0), dice));
  assert.deepEqual([one.configuration, one.draw], [[], undefined], "one effect needs no die");
  // An edited row keeps the die.
  assert.deepEqual(submit(dice, {effects: {1: {conditionId: "prone"}}}).definition.draw, dice.draw);

  const picked = valid(submit(dice, {choices: {effectMode: "user"}}).definition);
  assert.deepEqual([picked.draw, picked.configuration[0].options.some(option => "range" in option)], [undefined, false]);
  const all = valid(submit(dice, {choices: {effectMode: "all"}}).definition);
  assert.deepEqual([all.draw, all.configuration], [undefined, []]);

  // Any other draw is Advanced's: other numbers, a roll for each target, a table, or one filling another choice.
  const uneven = structuredClone(dice);
  uneven.draw.formula = "1d6";
  uneven.configuration[0].options[3].range = [4, 6];
  for ( const other of [uneven, {...dice, draw: {...dice.draw, perTarget: true}}, {...picked, draw: {choiceId: "effect-choice", table: "Compendium.x.y.RollTable.z"}}] ) {
    assert.equal(definitionToBuilder(other).effectChoiceReadOnly, true);
    assert.deepEqual(builderGaps(other), ["configuration", "draw"]);
    assert.deepEqual(submit(other, {choices: {effectMode: "all"}, effects: {1: {conditionId: "prone"}}}).definition.draw, other.draw);
  }
  const bag = {...potion, draw: {choiceId: "creature", table: "Compendium.x.y.RollTable.z"}, configuration: [{id: "creature", type: "option", options: []}]};
  assert.deepEqual(definitionToBuilder(bag).effectModes, ["all", "user"]);
  assert.deepEqual(submit(bag, {choices: {effectMode: "dice"}}).definition.draw, bag.draw);
  assert.deepEqual(submit(bag, {choices: {effectMode: "user"}}).definition.draw, bag.draw);
});

test("a Grappled or Restrained row keeps its escape DC (a Tentacle's 14)", () => {
  const tentacle = {schemaVersion: 1, id: "action:tentacle", label: "Tentacle", costs: {allOf: [{capability: "action", amount: 1}]},
    targeting: {type: "single", required: true, count: 1},
    effects: [{id: "effect-1", type: "condition", conditionId: "grappled", metadata: {escapeDC: 14}}]};
  assert.deepEqual([definitionToBuilder(tentacle).effects[0].escapes, definitionToBuilder(tentacle).effects[0].escapeDC], [true, 14]);
  assert.deepEqual(builderGaps(tentacle), []);
  assert.equal(submit(tentacle, {}).changed, false);
  assert.deepEqual(submit(tentacle, {effects: {0: {escapeDC: 16}}}).definition.effects[0].metadata, {escapeDC: 16});
  assert.equal(submit(tentacle, {effects: {0: {escapeDC: null}}}).definition.effects[0].metadata, undefined, "cleared");
});

test("every condition and custom effect row has the escape DC field, since any of them can be a hold (ESC P1)", () => {
  const cloak = {schemaVersion: 1, id: "action:engulf", label: "Engulf", costs: {allOf: [{capability: "action", amount: 1}]},
    targeting: {type: "single", required: true, count: 1},
    effects: [{id: "blind", type: "condition", conditionId: "blinded"},
      {id: "net", type: "effect", name: "Net", duration: {value: 1, units: "minutes"}, ruleElements: [], metadata: {escapeDC: 10}}]};
  assert.deepEqual(definitionToBuilder(cloak).effects.map(row => [row.escapes, row.escapeDC]), [[true, null], [true, 10]]);
  const edited = submit(cloak, {effects: {0: {escapeDC: 13}, 1: {escapeDC: 12}}}).definition.effects;
  assert.deepEqual(edited.map(effect => effect.metadata), [{escapeDC: 13}, {escapeDC: 12}]);
  const restoration = {...cloak, effects: [{id: "cure", type: "condition", conditionId: "blinded", levels: -1}]};
  assert.equal(definitionToBuilder(restoration).effects[0].escapes, false, "a removal row holds nothing, so no field");
});

test("an escape DC that is the save's own (\"save\": Entangle) has no field, so an edit elsewhere keeps it", () => {
  const entangle = {schemaVersion: 1, id: "action:entangle", label: "Entangle", costs: {allOf: [{capability: "action", amount: 1}]},
    targeting: {type: "single", required: true, count: 1},
    effects: [{id: "effect-1", type: "condition", conditionId: "restrained", metadata: {escapeDC: "save"}}]};
  assert.equal(definitionToBuilder(entangle).effects[0].escapes, false);
  assert.deepEqual(builderGaps(entangle), ["effects.metadata.escapeDC"]);
  assert.deepEqual(submit(entangle, {basics: {label: "Vines"}}).definition.effects[0].metadata, {escapeDC: "save"});
});

test("an effect row's save can be repeated at the end or start of each of its creature's turns (Hold Person)", () => {
  const hold = {schemaVersion: 1, id: "action:hold", label: "Hold", costs: {allOf: [{capability: "action", amount: 1}]},
    targeting: {type: "single", required: true, count: 1}, save: {ability: "wits", dc: {value: 13}},
    effects: [{id: "effect-1", type: "condition", conditionId: "paralyzed", saveOutcomePolicy: "failure", repeatSave: "turnEnd"}]};
  assert.equal(definitionToBuilder(hold).effects[0].repeatSave, "turnEnd");
  assert.deepEqual(builderGaps(hold), []);
  assert.equal(submit(hold, {}).changed, false);
  assert.equal(submit(hold, {effects: {0: {repeatSave: ""}}}).definition.effects[0].repeatSave, undefined);
  assert.equal(submit(hold, {effects: {0: {repeatSave: "turnStart"}}}).definition.effects[0].repeatSave, "turnStart");
  // A failed repeat's damage (not edited here: a gap) is kept with its repeat, and goes when the repeat does.
  const killer = {...hold, effects: [{...hold.effects[0], repeatDamage: [{id: "damage-1", expression: {type: "dice", number: 4, faces: 10},
    damageType: "psychic"}]}]};
  assert.deepEqual(builderGaps(killer), ["effects.repeatDamage"]);
  assert.equal(submit(killer, {effects: {0: {repeatSave: "turnStart"}}}).definition.effects[0].repeatDamage.length, 1);
  const cleared = submit(killer, {effects: {0: {repeatSave: ""}}});
  assert.equal(cleared.definition.effects[0].repeatDamage, undefined);
  assert.equal(validateActionDefinition(cleared.definition).ok, true);
});

test("a healing row can give Temporary Hit Points instead (False Life)", () => {
  const life = {schemaVersion: 1, id: "action:life", label: "Life", costs: {allOf: [{capability: "action", amount: 1}]},
    targeting: {type: "self"}, healing: [{id: "healing-1", expression: {type: "dice", number: 2, faces: 4}, healingType: "temporary"}]};
  assert.equal(definitionToBuilder(life).healing[0].temporary, true);
  assert.equal(submit(life, {}).changed, false);
  assert.equal(submit(life, {healing: {0: {temporary: false}}}).definition.healing[0].healingType, "healing");
  const heal = {...life, healing: [{...life.healing[0], healingType: "healing"}]};
  assert.equal(submit(heal, {healing: {0: {temporary: true}}}).definition.healing[0].healingType, "temporary");
});

test("a condition row can end its condition instead (Lesser Restoration); Exhaustion loses its levels", () => {
  const restore = {schemaVersion: 1, id: "action:restore", label: "Restore", costs: {allOf: [{capability: "action", amount: 1}]},
    targeting: {type: "single", required: true, count: 1}, effects: [{id: "effect-1", type: "condition", conditionId: "poisoned", levels: -1}]};
  assert.deepEqual([definitionToBuilder(restore).effects[0].removes, definitionToBuilder(restore).effects[0].levels], [true, 1]);
  assert.deepEqual(builderGaps(restore), []);
  assert.equal(submit(restore, {}).changed, false);
  assert.equal(submit(restore, {effects: {0: {removes: false}}}).definition.effects[0].levels, 1, "applies it again");
  const tired = {...restore, effects: [{id: "effect-1", type: "condition", conditionId: "exhaustion", levels: 2}]};
  assert.equal(submit(tired, {effects: {0: {removes: true}}}).definition.effects[0].levels, -2, "removes two levels");
});

test("a condition row says how long it lasts; one that ends its condition has no duration", () => {
  const venom = invented({effects: [{id: "effect-1", type: "condition", conditionId: "poisoned"}]});
  assert.equal(submit(venom, {}).changed, false, "no duration: until removed");
  const typed = built(venom, {effects: {0: {durationValue: "1"}}});
  assert.deepEqual(typed.effects[0].duration, {value: 1, units: "rounds"}, "typed before its unit is picked");
  const timed = built(typed, {effects: {0: {durationUnits: "hours"}}});
  assert.deepEqual(timed.effects[0].duration, {value: 1, units: "hours"});
  assert.equal(built(timed, {effects: {0: {durationUnits: ""}}}).effects[0].duration, undefined, "until removed again");
  assert.deepEqual(built(timed, {effects: {0: {removes: true}}}).effects[0], {id: "effect-1", type: "condition", conditionId: "poisoned", levels: -1});
  // The fields stand outside the condition/effect choice, so both kinds of row have them.
  const template = readFileSync(new URL("../templates/item/builder.hbs", import.meta.url), "utf8");
  assert.match(template, /\{\{else\}\}\s*<input[^>]*effects\.\{\{@index\}\}\.name"[^\n]*\s*\{\{\/if\}\}\s*\{\{#unless row\.removes\}\}\s*<label>[^\n]*\s*<input[^\n]*durationValue/u);
});

/** An invented Action to build on: `parts` over an Action that costs one Action. */
const invented = (parts = {}) => ({schemaVersion: 1, id: "action:lantern", label: "Humming Lantern", costs: {allOf: [{capability: "action", amount: 1}]},
  targeting: {type: "single", required: true, count: 1}, ...parts});
/** Submits `changes`, checks the result is valid, shown whole by the Builder and stable, and returns it. */
function built(definition, changes) {
  const result = submit(definition, changes);
  assert.deepEqual(result.errors, []);
  assert.deepEqual(validateActionDefinition(result.definition).errors, []);
  assert.deepEqual(builderGaps(result.definition), []);
  assert.equal(submit(result.definition, {}).changed, false);
  return result.definition;
}

test("a spell's school, components, ritual and cantrip are fields, and every other tag is one list", () => {
  const spell = invented({tags: ["spell", "school:illusion", "humming", "component:verbal"]});
  assert.deepEqual(builderGaps(spell), []);
  const {basics} = definitionToBuilder(spell);
  assert.deepEqual([basics.school, basics.verbal, basics.somatic, basics.tags], ["illusion", true, false, "humming"]);
  assert.deepEqual(built(spell, {basics: {somatic: true, ritual: true}}).tags,
    ["spell", "school:illusion", "humming", "component:verbal", "component:somatic", "ritual"]);
  assert.deepEqual(built(spell, {basics: {school: "evocation", tags: "glow, lamp"}}).tags,
    ["spell", "component:verbal", "school:evocation", "glow", "lamp"]);
  assert.deepEqual(built(spell, {basics: {school: "", verbal: false, tags: ""}}).tags, ["spell"]);
  assert.deepEqual(builderGaps(invented({tags: ["school:illusion", "school:evocation"]})), ["tags.school"]);
});

test("a use its user concentrates on keeps a duration; one worked out by formula stays", () => {
  const hum = built(invented(), {sustain: {concentration: true, value: "10", units: "minutes"}});
  assert.deepEqual(hum.concentration, {duration: {value: 10, units: "minutes"}});
  assert.equal(submit(hum, {sustain: {concentration: false}}).definition.concentration, null);
  const value = {type: "character-level"};
  const grown = invented({concentration: {duration: {value, units: "minutes"}}});
  assert.deepEqual(builderGaps(grown), ["concentration.duration.value"]);
  assert.deepEqual(submit(grown, {sustain: {units: "hours"}}).definition.concentration, {duration: {value, units: "hours"}});
});

test("an attack's Light, Thrown and Two-Handed properties and its ammunition are fields; only an attack fires any", () => {
  const sling = invented({attack: {type: "ranged", statistic: "weapon", defenseKey: "ac", properties: ["light"]}, ammunition: "glassBead",
    damage: [{id: "damage-1", expression: {type: "dice", number: 1, faces: 4}, damageType: "piercing"}]});
  assert.deepEqual(builderGaps(sling), []);
  const changed = built(sling, {roll: {light: false, thrown: true, twoHanded: true, ammunition: "arrow"}});
  assert.deepEqual([changed.attack.properties, changed.ammunition], [["thrown", "two-handed"], "arrow"]);
  assert.equal(submit(sling, {roll: {kind: "none"}}).definition.ammunition, null);
  assert.deepEqual(builderGaps({...sling, attack: {...sling.attack, properties: ["humming"]}}), ["attack.properties"]);
});

test("whose space it is used from: a bond, its mark, a distance, whose sight; its predicate is kept and named", () => {
  const all = built(invented(), {actsFrom: {bond: "marked", status: "echo", within: "30", ownSight: true, orSelf: true}});
  assert.deepEqual(all.actsFrom, {bond: "marked", status: "echo", within: 30, sight: "own", orSelf: true});
  assert.deepEqual(builderGaps(all), []);
  assert.deepEqual(built(all, {actsFrom: {bond: "summon", within: "", ownSight: false, orSelf: false}}).actsFrom, {bond: "summon"});
  assert.equal("actsFrom" in built(all, {actsFrom: {bond: ""}}), false);
  const seen = {...all, actsFrom: {bond: "summon", eligible: {equals: {path: "seenBySource", value: true}}}};
  assert.deepEqual(builderGaps(seen), ["actsFrom.eligible"]);
  assert.deepEqual(submit(seen, {actsFrom: {within: "10"}}).definition.actsFrom, {...seen.actsFrom, within: 10});
});

test("who may be targeted: willing, others, seen, some creature types, a size, a hold", () => {
  const all = built(invented(), {targets: {notHostile: true, notSelf: true, selfIfNone: true, seen: true, creatureTypes: ["beast", "plant"], maxSize: "large",
    sourceCondition: "grappled"}});
  assert.deepEqual(all.targeting, {type: "single", required: true, count: 1, notHostile: true, notSelf: true, selfIfNone: true, maxSize: "large",
    sourceCondition: "grappled", eligible: {all: [{equals: {path: "seenBySource", value: true}},
      {oneOf: {path: "actor.system.details.type", values: ["beast", "plant"]}}]}});
  // A multi-select posts its values in the order picked: the same set changes nothing.
  assert.equal(submit(all, {targets: {creatureTypes: ["plant", "beast"]}}).changed, false);
  assert.deepEqual(built(all, {targets: {seen: false, creatureTypes: ["ooze"]}}).targeting.eligible, {equals: {path: "actor.system.details.type", value: "ooze"}});
  assert.equal("eligible" in built(all, {targets: {seen: false, creatureTypes: []}}).targeting, false);
  const evil = built(all, {targets: {seen: false, creatureTypes: ["ooze"], alignments: ["evil"]}});
  assert.deepEqual(evil.targeting.eligible, {all: [{equals: {path: "actor.system.details.type", value: "ooze"}},
    {equals: {path: "actor.system.details.alignment", value: "evil"}}]});
  assert.equal(submit(evil, {targets: {alignments: ["evil"]}}).changed, false);
  assert.deepEqual(built(evil, {targets: {creatureTypes: [], alignments: ["good", "lawful"]}}).targeting.eligible,
    {oneOf: {path: "actor.system.details.alignment", values: ["good", "lawful"]}});

  const wary = invented({targeting: {type: "single", required: true, count: 1, eligible: {bloodied: true}}});
  assert.deepEqual(builderGaps(wary), ["targeting.eligible"]);
  assert.deepEqual(submit(wary, {targets: {seen: true}}).definition.targeting.eligible, {bloodied: true}, "a predicate no field shows is kept");
  const rays = built(invented({targeting: {type: "multiple", required: true, count: 3, refinementPolicy: {minSelections: 1}}}), {targets: {repeatable: true, choose: true}});
  assert.deepEqual([rays.targeting.repeatable, rays.targeting.refinementPolicy], [true, {minSelections: 1, requiresSelection: true}]);
  assert.deepEqual(built(rays, {targets: {atLeast: ""}}).targeting.refinementPolicy, {requiresSelection: true});
});

test("when it can be used: a condition, a later turn, its user's turn, a place to hide", () => {
  const later = {not: {equals: {path: "startedThisTurn.humming", value: true}}};
  const hum = built(invented(), {requires: {condition: "humming", laterTurn: true}});
  assert.deepEqual(hum.requires, {all: [{hasCondition: "humming"}, later]});
  const unhurt = built(invented(), {requires: {health: "unhurt"}});
  assert.deepEqual([unhurt.requires, definitionToBuilder(unhurt).requires.health], [{equals: {path: "damaged", value: false}}, "unhurt"]);
  const hurt = built(unhurt, {requires: {health: "damaged", ownTurn: true}});
  assert.deepEqual([definitionToBuilder(hurt).requires.health, builderGaps(hurt).includes("requires")], ["damaged", false]);
  assert.deepEqual(built(hum, {requires: {condition: "", ownTurn: true}}).requires, {equals: {path: "ownTurn", value: true}});
  assert.equal(submit(hum, {requires: {condition: "", laterTurn: false}}).definition.requires, null);
  assert.equal(definitionToBuilder(built(invented(), {requires: {hidden: true}})).requires.hidden, true);
  const odd = invented({requires: {any: [{hasCondition: "a"}, {hasCondition: "b"}]}});
  assert.deepEqual(builderGaps(odd), ["requires"]);
  assert.deepEqual(submit(odd, {requires: {ownTurn: true}}).definition.requires, odd.requires, "kept");
});

test("a changed requirement drops the old one's reason, and nothing else of the metadata", () => {
  const hide = built(invented({metadata: {requiresReason: "WILDPATH.ACTIONBAR.Reason.HidingPlace"}}), {basics: {label: "Vanish"}});
  assert.equal(hide.metadata.requiresReason, "WILDPATH.ACTIONBAR.Reason.HidingPlace", "another section keeps it");
  const changed = built({...hide, requires: built(invented(), {requires: {hidden: true}}).requires}, {requires: {hidden: false, ownTurn: true}});
  assert.deepEqual([changed.requires, changed.metadata], [{equals: {path: "ownTurn", value: true}}, undefined]);
  assert.deepEqual(built({...hide, metadata: {...hide.metadata, note: "x"}}, {requires: {ownTurn: true}}).metadata, {note: "x"});
});

test("a refill's amount is a number or a formula, and it can refuse a full pool", () => {
  const refill = invented({restores: [{resourceId: "embers", amount: 1}]});
  const half = built(refill, {restores: {0: {amount: "floor(level / 2)", refuseWhenFull: true}}});
  assert.equal(half.restores[0].refuseWhenFull, true);
  assert.deepEqual([definitionToBuilder(half).restores[0].amount, half.restores[0].amountExpression.type], ["level / 2", "divide"], "a division rounds down");
  assert.deepEqual(built(half, {restores: {0: {amount: "3", refuseWhenFull: false}}}).restores, [{resourceId: "embers", amount: 3}]);
  // Dice are rolled as it is used.
  const rolled = built(refill, {restores: {0: {amount: "1d4 + 1"}}});
  assert.deepEqual([rolled.restores[0].amountExpression.terms[0].type, definitionToBuilder(rolled).restores[0].amount, builderGaps(rolled)], ["dice", "1d4 + 1", []]);
});

test("a chosen number of charges is paid from its pool and scales damage and targets", async () => {
  const {createResolvedActionPreview} = await import("../module/helpers/action-configuration.mjs");
  const wand = invented({range: {type: "ranged", normal: {value: 60, unit: "ft"}},
    damage: [{id: "spark", expression: {type: "dice", number: 2, faces: 6}, damageType: "lightning", provenance: "additional"}]});
  const made = built(wand, {charges: {pool: "embers", min: 1, max: 3, upcast: "1d6", targets: 1}});
  const preview = createResolvedActionPreview({definition: made, choices: {charges: 3},
    actorSystem: {resources: {action: {value: 1, max: 1}}, pools: [{id: "embers", label: "Embers", value: 5, max: 5}]}});
  assert.equal(preview.ok, true);
  assert.equal(preview.preview.damageExpressions[0].formula, "4d6", "two charges above the first");
  assert.equal(preview.configuration.effectiveDefinition.targeting.count, 3);
  assert.ok(JSON.stringify(preview.configuration.effectiveDefinition.costs).includes('"embers"'));
  // Changing the least counts the scaling from it; no pool, no choice.
  const more = built(made, {charges: {min: 2}});
  assert.deepEqual([more.configuration[0].options.map(option => option.value), more.configuration[0].effects.map(effect => effect.baseLevel)], [[2, 3], [2, 2]]);
  assert.deepEqual(submit(made, {charges: {pool: ""}}).definition.configuration, []);
  assert.deepEqual(submit(made, {charges: {upcast: "2"}}).errors.map(error => [error.field, error.key]), [["charges.upcast", "DiceOnly"]]);
});

test("a spell cast at a fixed level with no slot, and slots that add healing, targets or area", () => {
  const spell = invented({tags: ["spell"], healing: [{id: "healing-1", expression: {type: "dice", number: 1, faces: 8}, healingType: "healing"}]});
  const slot = built(spell, {slot: {level: 2, healing: "1d8", targets: 1}});
  assert.deepEqual(slot.configuration[0].effects.map(effect => [effect.type, effect.baseLevel, effect.perLevel ?? effect.componentIds]),
    [["scaleHealing", 2, ["healing-1"]], ["scaleTargets", 2, 1]]);
  const fixed = built(slot, {slot: {fixed: 4}});
  assert.deepEqual(fixed.configuration, [{id: "spell-slot", type: "option", label: "WILDPATH.PROMPT.CastLevel", required: true, fromCast: true,
    options: [{id: "level-4", label: "4", value: 4, metadata: {castingLevel: 4}}], effects: slot.configuration[0].effects}]);
  assert.deepEqual([definitionToBuilder(fixed).slot.level, definitionToBuilder(fixed).slot.fixed], [2, 4], "grown from its own level");
  assert.equal(built(fixed, {slot: {fixed: ""}}).configuration[0].type, "resource");
  const fog = invented({tags: ["spell"], targeting: {type: "area"}, area: {shape: "radial", size: {value: 10, unit: "ft"}}});
  assert.deepEqual(built(fog, {slot: {level: 1, area: 20}}).configuration[0].effects, [{type: "scaleArea", levelChoiceId: "spell-slot", baseLevel: 1, perLevel: 20}]);
  // Scaling another row than the first, or from another level, has no field.
  const other = {...slot, configuration: [{...slot.configuration[0], effects: [{...slot.configuration[0].effects[0], componentIds: ["healing-2"]}]}]};
  assert.deepEqual(builderGaps(other), ["configuration.scaleHealing"]);
});

test("a lasting area: what it does to creatures in it, hides, slows, blocks, and what ends it", () => {
  const cloud = invented({tags: ["spell", "school:conjuration"], targeting: {type: "area"}, range: {type: "ranged", normal: {value: 60, unit: "ft"}},
    area: {shape: "radial", size: {value: 20, unit: "ft"}, persistence: {duration: {unit: "round", value: 10}, triggers: []}}});
  const thick = built(cloud, {area: {obscures: "heavily", affects: "enemies", difficult: true, difficultCost: 3, blocks: ["sight", "move"], endedBy: "wind, tide"}});
  assert.deepEqual(thick.area.persistence, {oncePerTurn: true, duration: {unit: "round", value: 10}, triggers: [], concentration: false, obscures: "heavily",
    affects: "enemies", difficultTerrain: {types: [], cost: 3}, blocks: ["sight", "move"], endsWhenReached: [{actions: {tagsAny: ["wind", "tide"]}}]});
  assert.equal(built(cloud, {area: {ends: ["itemGone"]}}).area.persistence.endsWhen, "itemGone");
  const both = built(cloud, {area: {ends: ["sourceUnconscious", "itemLost"]}});
  assert.deepEqual([both.area.persistence.endsWhen, builderGaps(both)], [["sourceUnconscious", "itemLost"], []]);
  assert.equal("endsWhen" in built(both, {area: {ends: []}}).area.persistence, false);
  const ring = {...cloud, area: {...cloud.area, width: {value: 5, unit: "ft"}}};
  assert.deepEqual([built(ring, {area: {ends: ["itemGone"]}}).area.width, "width" in built(ring, {area: {shape: "cube"}}).area],
    [{value: 5, unit: "ft"}, false], "a ring stays a ring");
  const added = addBuilderRow(cloud, "triggers");
  assert.equal(validateActionDefinition(added).ok, true);
  assert.deepEqual(builderGaps(added), []);
  const stings = built(added, {triggers: {0: {events: ["turn.started", "area.entered"], once: "turn", formula: "2d4", damageType: "Poison",
    condition: "poisoned", save: "fortitude", dc: "8 + prof + spellmod", onSuccess: "half"}}});
  const [trigger] = stings.area.persistence.triggers;
  assert.deepEqual([trigger.on, trigger.once], [["turn.started", "area.entered"], "turn"]);
  assert.deepEqual(trigger.action.damage[0].saveOutcomePolicy, {failure: "full", success: "half"});
  assert.deepEqual([trigger.action.damage[0].damageType, trigger.action.damage[0].expression], ["poison", {type: "dice", number: 2, faces: 4}]);
  assert.deepEqual(trigger.action.effects, [{id: "effect-1", type: "condition", saveOutcomePolicy: "failure", conditionId: "poisoned"}]);
  assert.deepEqual([trigger.action.save.ability, trigger.action.tags], ["fortitude", ["spell", "school:conjuration"]]);
  const calm = built(stings, {triggers: {0: {save: "", formula: ""}}}).area.persistence.triggers[0].action;
  assert.deepEqual([calm.save, calm.damage, calm.effects], [null, [], [{id: "effect-1", type: "condition", conditionId: "poisoned"}]]);
  assert.deepEqual(submit(stings, {triggers: {0: {formula: "2d", dc: "1d4"}}}).errors.map(error => error.field), ["triggers.0.formula", "triggers.0.dc"]);
  assert.deepEqual(removeBuilderRow(stings, "triggers", 0).area.persistence.triggers, []);
  assert.deepEqual(addBuilderRow(invented(), "triggers"), invented(), "no lasting area, nothing to add to");

  // What a row does not show is a gap, and is kept when the row changes.
  const second = {id: "damage-2", expression: {type: "dice", number: 1, faces: 4}, damageType: "cold"};
  const more = structuredClone(stings);
  more.area.persistence.triggers[0].turnOf = "source";
  more.area.persistence.triggers[0].action.damage.push(second);
  assert.deepEqual(builderGaps(more).filter(gap => gap.startsWith("area")), ["area.persistence.triggers.action.damage", "area.persistence.triggers.action.damage.saveOutcomePolicy",
    "area.persistence.triggers.turnOf"]);
  const kept = submit(more, {triggers: {0: {formula: "3d4"}}}).definition.area.persistence.triggers[0];
  assert.deepEqual([kept.turnOf, kept.action.damage[1].id, kept.action.damage[0].expression.number], ["source", "damage-2", 3]);
});

test("an effect row: on the user, on a successful save, until something happens, tagged, by size, adding up", () => {
  const hum = invented({save: {ability: "wits", dc: {value: 13}}, effects: [{id: "effect-1", type: "effect", name: "Humming", duration: {value: 1, units: "minutes"},
    ruleElements: [], saveOutcomePolicy: "failure"}, {id: "effect-2", type: "condition", conditionId: "invisible"}]});
  const changed = built(hum, {effects: {0: {onUser: true, onFailedSave: false, onSuccessfulSave: true, endsWhen: ["damaged"], maxSize: "medium", separate: true,
    repeatOnDamage: true, tags: "tune, curse"}, 1: {endsWhen: ["attacks", "casts"], separate: true, toggle: true}}});
  assert.deepEqual(changed.effects[0], {...hum.effects[0], saveOutcomePolicy: "success", metadata: {tags: ["tune", "curse"]}, appliesTo: "source",
    repeatOnDamage: true, maxSize: "medium", stack: "separate", endsWhen: "damaged"});
  // A condition's endings are in its metadata, where the engine reads them; only a custom effect adds up.
  assert.deepEqual(changed.effects[1], {...hum.effects[1], metadata: {endsWhen: ["attacks", {when: "acts", actions: {tagsAny: ["cast"]}}]}});
  // A condition written with its endings at the row's root keeps one place for them once they are changed here.
  const rooted = {...hum, effects: [{id: "c", type: "condition", conditionId: "prone", endsWhen: "attacked"}]};
  assert.deepEqual(definitionToBuilder(rooted).effects[0].endsWhen, ["attacked"]);
  const [moved] = built(rooted, {effects: {0: {endsWhen: ["damaged"]}}}).effects;
  assert.deepEqual([moved.endsWhen, moved.metadata.endsWhen], [undefined, "damaged"]);
  // Endings written in both places all count, so all are shown.
  assert.deepEqual(definitionToBuilder({...hum, effects: [{...rooted.effects[0], metadata: {endsWhen: "damaged"}}]}).effects[0].endsWhen.toSorted(),
    ["attacked", "damaged"]);
  const cleared = built(changed, {effects: {0: {onUser: false, onSuccessfulSave: false, endsWhen: [], maxSize: "", separate: false, repeatOnDamage: false, tags: ""},
    1: {endsWhen: []}}});
  assert.deepEqual(cleared.effects, [{id: "effect-1", type: "effect", name: "Humming", duration: {value: 1, units: "minutes"}, ruleElements: []}, hum.effects[1]]);
  // Used again it ends: only without the save it would replace.
  const {save: _save, ...unsaved} = hum;
  const quiet = {...unsaved, effects: [{id: "effect-1", type: "effect", name: "Humming", ruleElements: []}, hum.effects[1]]};
  const toggled = built(quiet, {effects: {0: {onUser: true, toggle: true}, 1: {toggle: true}}});
  assert.deepEqual(toggled.effects, [{...quiet.effects[0], appliesTo: "source", toggle: true}, hum.effects[1]]);
  assert.deepEqual(built(toggled, {effects: {0: {onUser: false, toggle: false}}}).effects, quiet.effects);
  assert.deepEqual(validateActionDefinition({...toggled, save: hum.save}).errors.map(entry => entry.path), ["effects.0.toggle"]);
  const watched = {...hum, effects: [{...hum.effects[0], endsWhen: {when: "statusEnds", status: "raging"}}]};
  assert.deepEqual(builderGaps(watched), ["effects.endsWhen"]);
  assert.deepEqual(submit(watched, {effects: {0: {endsWhen: ["attacks"]}}}).definition.effects[0].endsWhen, watched.effects[0].endsWhen, "kept");
});

test("what it ends on its targets, healing its user, and targets that teleport along", () => {
  const cleanse = built(invented(), {ends: {spells: "slot", tags: "curse", statuses: "blinded, humming", areas: true, fromSource: true}});
  assert.deepEqual(cleanse.ends, {spells: "slot", tags: ["curse"], statuses: ["blinded", "humming"], areas: true, fromSource: true});
  assert.deepEqual(built(cleanse, {ends: {spells: "3", tags: "", statuses: "", areas: false}}).ends, {spells: 3, fromSource: true});
  assert.equal(submit(cleanse, {ends: {spells: "", tags: "", statuses: "", areas: false}}).definition.ends, null, "whose effects says nothing alone");
  assert.deepEqual(builderGaps(invented({ends: {contagions: true}})), ["ends.contagions"]);

  const again = built(invented(), {ends: {statuses: "frightened", instead: "repeatSave"}});
  assert.deepEqual([again.ends, builderGaps(again)], [{statuses: ["frightened"], instead: {repeatSave: true}}, []]);
  const longer = built(again, {ends: {instead: "addTime", addTime: "2", addTimeUnits: "hours"}});
  assert.deepEqual(longer.ends.instead, {addTime: {value: 2, units: "hours"}});
  assert.deepEqual(built(longer, {ends: {instead: ""}}).ends, {statuses: ["frightened"]});

  const drain = invented({healing: [{id: "healing-1", expression: {type: "constant", value: 5}, healingType: "healing"}], teleport: {distance: 30}});
  const both = built(drain, {healing: {0: {onUser: true}}, teleport: {withTargets: true}});
  assert.deepEqual([both.healing[0].appliesTo, both.teleport], ["source", {distance: 30, withTargets: true}]);
  // To marked Regions instead (`teleport.to`), which wins over the distance.
  const marked = built(both, {teleport: {marks: "cell, vault", random: true, targetsOnly: true}});
  assert.deepEqual([marked.teleport, builderGaps(marked)], [{to: {marks: ["cell", "vault"], random: true}, who: "targets"}, []]);
  assert.deepEqual(built(marked, {teleport: {random: false, targetsOnly: false, withTargets: true}}).teleport, {to: {marks: ["cell", "vault"]}, withTargets: true});
  assert.deepEqual(built(marked, {teleport: {marks: "", distance: "20", targetsOnly: false}}).teleport, {distance: 20});
  assert.equal("appliesTo" in built(both, {healing: {0: {onUser: false}}}).healing[0], false);
});

test("a choice is built on the Builder: each option applies parts of the Action, costs, refills or changes the damage type", () => {
  const start = invented({damage: [{id: "damage-1", expression: {type: "dice", number: 2, faces: 6}, damageType: "fire"}],
    healing: [{id: "healing-1", expression: {type: "dice", number: 1, faces: 8}, healingType: "healing"}],
    effects: [{id: "effect-1", type: "condition", conditionId: "prone"}, {id: "effect-2", type: "condition", conditionId: "blinded"}]});
  let glow = addBuilderRow(start, "picks");
  assert.deepEqual([validateActionDefinition(glow).ok, builderGaps(glow), definitionToBuilder(glow).picks[0].options.map(({value}) => value)], [true, [], ["option-1", "option-2"]]);
  glow = built(glow, {picks: {0: {label: "Glow", options: {0: {value: "option-1", label: "Burn", parts: ["damage-1", "effect-1"], pool: "embers", amount: "2"},
    1: {value: "option-2", label: "Mend", parts: ["healing-1"], restores: "sparks", restored: "3"}}}}});
  const [choice] = glow.configuration;
  assert.deepEqual([choice.label, choice.options, choice.effects], ["Glow", [{id: "option-1", value: "option-1", label: "Burn", effects: [{type: "add-cost", cost: {allOf: [{capability: "embers", amount: 2}]}}]},
    {id: "option-2", value: "option-2", label: "Mend", effects: [{type: "restore", resourceId: "sparks", amount: 3}]}],
  [{type: "keepEffect", effectIds: ["damage-1", "effect-1", "healing-1"], keep: {"option-1": ["damage-1", "effect-1"], "option-2": ["healing-1"]}}]]);
  // As the engine reads it: Burn deals its damage and knocks prone, the blindness no option lists always comes.
  const use = (definition, choices) => {
    const {ok, configuration: resolved, errors} = resolveActionConfiguration({definition, choices, actorSystem: {pools: [{id: "action", value: 1, max: 1}, {id: "embers", value: 5, max: 5}, {id: "sparks", value: 0, max: 5}]}});
    assert.ok(ok, JSON.stringify(errors));
    return ["damage", "healing", "effects"].flatMap(part => (resolved.effectiveDefinition[part] ?? []).map(({id}) => id));
  };
  assert.deepEqual([use(glow, {"choice-1": "option-1"}), use(glow, {"choice-1": "option-2"})], [["damage-1", "effect-1", "effect-2"], ["healing-1", "effect-2"]]);
  // More than one may be picked: each picked option's parts come.
  const several = built(glow, {picks: {0: {many: true, max: "2"}}});
  assert.deepEqual([several.configuration[0].type, several.configuration[0].max, use(several, {"choice-1": ["option-1", "option-2"]})], ["select-many", 2, ["damage-1", "healing-1", "effect-1", "effect-2"]]);
  // Nothing picked: one that must be answered is refused, and one that need not leaves out what its options list.
  assert.equal(resolveActionConfiguration({definition: several, choices: {"choice-1": {values: []}}, actorSystem: {pools: [{id: "action", value: 1, max: 1}]}}).code, "MISSING_REQUIRED_CHOICE");
  const free = built(several, {picks: {0: {required: false}}});
  assert.deepEqual([use(free, {"choice-1": {values: []}}), use(free, {}), use(built(glow, {picks: {0: {required: false}}}), {})], [["effect-2"], ["effect-2"], ["effect-2"]]);
  // A removed row leaves its options; a removed option frees what only it applied, and the last option takes the choice along.
  const calm = removeBuilderRow(glow, "effects", 0);
  assert.deepEqual(calm.configuration[0].effects[0].keep, {"option-1": ["damage-1"], "option-2": ["healing-1"]});
  const single = removeBuilderRow(glow, "picks", 0, 0);
  assert.deepEqual([single.configuration[0].options.length, single.configuration[0].effects[0].effectIds], [1, ["healing-1"]]);
  assert.deepEqual([removeBuilderRow(single, "picks", 0, 0).configuration, removeBuilderRow(glow, "picks", 0).configuration], [[], []]);
  const third = built(addBuilderRow(glow, "picks", {index: 0}), {picks: {0: {preset: "option-3", options: {2: {value: "option-3", damageType: "Cold"}}}}});
  assert.deepEqual([third.configuration[0].defaultValue, third.configuration[0].options[2]], ["option-3", {id: "option-3", value: "option-3", label: "3", effects: [{type: "replaceDamageType", damageType: "cold"}]}]);
  // One effect an option each is still this choice, not "apply one of these".
  const each = built(addBuilderRow(invented({effects: start.effects}), "picks"), {picks: {0: {options: {0: {value: "option-1", parts: ["effect-1"]}, 1: {value: "option-2", parts: ["effect-2"]}}}}});
  assert.deepEqual([definitionToBuilder(each).choices.effectMode, definitionToBuilder(each).picks.length, addBuilderRow(each, "effects").configuration], ["all", 1, each.configuration]);
  assert.deepEqual(builderIssues({...each, configuration: [{...each.configuration[0], label: ""}]}).filter(({section}) => section === "picks").map(({key}) => key), ["NoLabel"]);
});

test("a choice the rows can't show whole stays Advanced: one another part reads, and an option that does more", () => {
  const choice = {id: "kind", type: "select-one", label: "Kind", required: true, options: [{id: "a", label: "A"}, {id: "b", label: "B"}]};
  const read = invented({summon: {actorRef: "Actor.a", count: 1, variantChoiceId: "kind"}, configuration: [choice]});
  const more = invented({configuration: [{...choice, options: [{id: "a", label: "A", effects: [{type: "scaleDamage", dice: {number: 1, faces: 6}}]}]}]});
  for ( const definition of [read, more, invented({configuration: [{...choice, effects: [{type: "bindChoice"}]}]})] ) {
    assert.deepEqual([definitionToBuilder(definition).picks, builderGaps(definition).includes("configuration"), submit(definition, {basics: {magical: true}}).definition.configuration],
      [[], true, definition.configuration]);
  }
  // A language key is shown in words, and stays a key until it is typed over.
  const localize = text => ((text === "WILDPATH.X") ? "Which" : text);
  const keyed = invented({configuration: [{...choice, label: "WILDPATH.X"}]});
  assert.equal(definitionToBuilder(keyed, {localize}).picks[0].label, "Which");
  assert.equal(builderToDefinition({picks: {0: {id: "kind", label: "Which"}}}, keyed, {localize}).changed, false);
});

test("a choice that says which enchantment an Item gets is Advanced only: its options are that list's places", () => {
  const configuration = [{id: "item", type: "select-one", label: "Item", required: true, options: [], optionsFrom: {type: "gear"}},
    {id: "kind", type: "option", label: "Kind", required: true, options: [{id: "0", label: "A", value: "0"}, {id: "1", label: "B", value: "1"}]}];
  const definition = invented({configuration, enchant: {choiceId: "item", optionChoiceId: "kind", key: "edge", effects: [{ruleElements: []}, {ruleElements: []}]}});
  assert.deepEqual([definitionToBuilder(definition).picks, builderGaps(definition).includes("configuration")], [[], true]);
});

test("two options written by hand with one value keep their own labels when either is edited", () => {
  const definition = invented({configuration: [{id: "kind", type: "select-one", label: "Kind", required: true, options: [{id: "a", value: "x", label: "One"}, {id: "b", value: "x", label: "Two"}]}]});
  const edited = submit(definition, {picks: {0: {options: {0: {value: "x", label: "First"}, 1: {value: "x", label: "Two"}}}}}).definition;
  assert.deepEqual(edited.configuration[0].options.map(({label}) => label), ["First", "Two"]);
});

test("a list of creatures emptied takes its choice along: a transformation then has no form, a summon is gone", () => {
  const configuration = [{id: "creature", type: "select-one", label: "Creature", required: true, options: [{id: "Actor.a", label: "A"}, {id: "Actor.b", label: "B"}]}];
  const change = submit(invented({configuration, transform: {choiceId: "creature"}}), {transform: {forms: []}}).definition;
  assert.deepEqual([change.transform, change.configuration, builderIssues(change).filter(({level}) => level === "error").map(({key}) => key)], [{}, [], ["NoForm"]]);
  const call = submit(invented({configuration, summon: {choiceId: "creature"}}), {summon: {creatures: []}}).definition;
  assert.deepEqual([call.summon, call.configuration], [null, []]);
});

test("a transformation is built on the Builder: its forms, whose shape, what is kept and how it ends", () => {
  const [bat, wolf] = ["Compendium.wildpath.srd-creatures.Actor.mmBat00000000000", "Actor.wolf000000000000"];
  const start = {schemaVersion: 1, id: "action:change", label: "Change", costs: {allOf: [{capability: "action", amount: 1}]}, targeting: {type: "self"}};
  const write = (definition, transform) => submit(definition, {transform}, {nameOf: uuid => (uuid === wolf ? "Wolf" : null)}).definition;
  const blank = write(start, {into: "form"});
  assert.deepEqual(builderIssues(blank).map(({level, section, key}) => [level, section, key]), [["error", "transform", "NoForm"]], "not saved, and said in plain words");
  const one = write(start, {into: "form", forms: [bat]});
  assert.deepEqual([one.transform, validateActionDefinition(one).ok, builderGaps(one)], [{formRef: bat}, true, []]);
  const two = write(one, {forms: [bat, wolf], hitPoints: "temporaryKept", value: "1", units: "hours", concentration: true, limit: "number", challenge: "0.5"});
  assert.deepEqual(two.transform, {choiceId: "form", temporaryHealth: "form", untilTemporaryHealthLost: false, duration: {value: 1, units: "hours"}, concentration: true,
    limits: {challenge: 0.5}});
  assert.deepEqual(two.configuration, [{id: "form", type: "select-one", label: "WILDPATH.BUILDER.Transform.Choice", required: true,
    options: [{id: bat, label: bat}, {id: wolf, label: "Wolf"}]}]);
  assert.deepEqual([validateActionDefinition(two).ok, builderGaps(two), submit(two, {}).changed], [true, [], false]);
  // A creature's name in the list stays as it is written.
  two.configuration[0].options[1].label = "Dire Wolf (CR 1)";
  assert.deepEqual(write(two, {forms: [wolf]}).configuration[0].options, [{id: wolf, label: "Dire Wolf (CR 1)"}]);
  const kept = write(one, {takes: ["defenses.ac.value"], keepItemTypes: [], copies: ["action"], keepsSpellcasting: true, hitPoints: "fresh", status: "bat-form"});
  assert.deepEqual(kept.transform, {formRef: bat, keepsSpellcasting: true, takes: ["defenses.ac.value"], keepItemTypes: [], copies: ["action"], status: "bat-form", hitPoints: "fresh"});
  // Another kind of change takes only what it can have, and its forms' choice goes.
  const body = write({...two, targeting: {type: "single", required: true, count: 1}}, {into: "target", hitPoints: "form"});
  assert.deepEqual([body.transform, body.configuration, validateActionDefinition(body).ok, builderGaps(body)],
    [{duration: {value: 1, units: "hours"}, concentration: true, formFrom: "target", hitPoints: "form"}, [], true, []]);
  assert.deepEqual(builderIssues(write(start, {into: "target"})).map(({key}) => key), ["NeedsOneTarget"]);
  assert.deepEqual([write(two, {into: "revert"}).transform, write(two, {into: ""}).transform, write(two, {into: ""}).configuration], [{revert: true}, null, []]);
});

test("what a transformation's fields can't show is kept: limits by class level, a drawn form, places traded", () => {
  const limits = {class: "druid", rows: {2: {cr: 0.25}}};
  const wild = {schemaVersion: 1, id: "action:wild", label: "Wild", costs: {allOf: []}, transform: {choiceId: "form", limits, duration: {class: "druid", perLevel: 0.5, units: "hours"}},
    configuration: [{id: "form", type: "select-one", label: "Form", required: true, options: [{id: "Actor.a", label: "A", range: [1, 1]}, {id: "Actor.b", label: "B", range: [2, 2]}]}]};
  assert.deepEqual(builderGaps(wild), ["transform.duration.class", "transform.duration.perLevel", "transform.limits.class", "transform.limits.rows"]);
  assert.deepEqual(submit(wild, {transform: {value: "3", limit: "self", concentration: true}}).definition.transform, {...wild.transform, concentration: true});
  const drawn = {...wild, transform: {choiceId: "form"}, draw: {choiceId: "form", formula: "1d2"}};
  assert.deepEqual([definitionToBuilder(drawn).formsReadOnly, submit(drawn, {transform: {forms: ["Actor.c"], concentration: true}}).definition.configuration], [true, drawn.configuration]);
  assert.deepEqual(builderGaps(drawn), ["configuration", "draw", "transform.choiceId"]);
  assert.equal(submit(drawn, {transform: {into: ""}}).definition.draw, null, "the die has nothing left to choose");
});

test("what it uses right after is a row: a weapon picked at use, another action, at whom and when", () => {
  const base = {schemaVersion: 1, id: "action:lunge", label: "Lunge", costs: {allOf: [{capability: "action", amount: 1}]}};
  let definition = addBuilderRow(base, "uses");
  assert.deepEqual(definition.uses, [{action: "{{weapon}}", target: "pick"}]);
  assert.deepEqual([definition.configuration.map(({id}) => id), validateActionDefinition(definition).ok, builderGaps(definition), definitionToBuilder(definition).picks], [["weapon"], true, [], []]);
  // Another action needs no choice of a weapon; naming one again asks for it.
  const changed = submit(definition, {uses: {0: {action: "common:shove", target: "other", missed: true, anyRange: true}}}).definition;
  assert.deepEqual([changed.uses, changed.configuration], [[{action: "common:shove", target: "other", when: "missed", anyRange: true}], []]);
  assert.equal(submit(changed, {uses: {0: {action: "{{weapon}}", missed: false, anyRange: false}}}).definition.configuration.length, 1);
  const plain = submit(changed, {uses: {0: {missed: false, anyRange: false}}}).definition;
  assert.deepEqual(plain.uses, [{action: "common:shove", target: "other"}]);
  assert.equal("uses" in removeBuilderRow(plain, "uses", 0), false);
  // What a use changes on the action it uses has no field, and stays.
  definition = {...definition, uses: [{...definition.uses[0], with: {attack: {ability: "spellcasting"}}}]};
  assert.deepEqual(builderGaps(definition), ["uses.with"]);
  assert.deepEqual(submit(definition, {uses: {0: {target: "same"}}}).definition.uses[0], {action: "{{weapon}}", target: "same", with: {attack: {ability: "spellcasting"}}});
  // Another part that reads the picked weapon keeps the choice when the use goes.
  const shared = {...definition, effects: [{id: "effect-1", type: "effect", name: "Edge", magicWeapon: "{{weapon}}"}]};
  assert.equal(removeBuilderRow(shared, "uses", 0).configuration.length, 1);
});

test("a custom effect gives its creature Actions to use later; a spell that goes on keeps its concentration", () => {
  const breath = {name: "Fire Breath", type: "action", img: "breath.svg", system: {definition: {schemaVersion: 1, id: "action:breath", label: "Fire Breath", costs: {allOf: []}}}};
  const base = {schemaVersion: 1, id: "action:gift", label: "Gift", costs: {allOf: []}, targeting: {type: "self"},
    effects: [{id: "effect-1", type: "effect", name: "Gift", duration: {value: 1, units: "minutes"}, ruleElements: []}, {id: "effect-2", type: "condition", conditionId: "prone"}]};
  const given = giveActions(base, 0, [breath, {...breath, name: "Ice Breath"}]);
  assert.deepEqual(definitionToBuilder(given).effects[0].actions.map(({name}) => name), ["Fire Breath", "Ice Breath"]);
  assert.deepEqual([validateActionDefinition(given).ok, builderGaps(given), giveActions(base, 1, [breath])], [true, [], base]);
  const one = removeBuilderRow(given, "effects", 0, 0);
  assert.deepEqual(one.effects[0].grantedActions.map(({name}) => name), ["Ice Breath"]);
  assert.deepEqual(removeBuilderRow(one, "effects", 0, 0), base);
  // A condition gives none.
  assert.equal("grantedActions" in submit(given, {effects: {0: {kind: "condition", conditionId: "prone"}}}).definition.effects[0], false);
  // What a given Action itself could not show is a gap of the one that gives it.
  assert.deepEqual(builderGaps(giveActions(base, 0, [{...breath, system: {definition: {...breath.system.definition, moveArea: {distance: 30}}}}])), ["effects.grantedActions.moveArea"]);

  const spell = {...base, tags: ["spell"], metadata: {spellLevel: 2}, effects: [{...base.effects[0], concentration: true}]};
  const goesOn = submit(spell, {basics: {followUp: true}}).definition;
  assert.deepEqual([startsConcentration(spell), startsConcentration(goesOn), goesOn.metadata], [true, false, {spellLevel: 2, followUp: true}]);
  assert.deepEqual(submit(goesOn, {basics: {followUp: false}}).definition.metadata, {spellLevel: 2});
});

test("the small parts: fixed bonuses, what its controller pays, a stable target, a stopped action, one effect at a time, Items by a list", () => {
  const blast = {schemaVersion: 1, id: "action:blast", label: "Blast", tags: ["spell"], costs: {allOf: []}, attack: {type: "ranged", statistic: "spell"},
    effects: [{id: "effect-1", type: "effect", name: "Mark", duration: {value: 1, units: "minutes"}, ruleElements: []}]};
  const made = submit(blast, {roll: {fixedBonus: 7, dcBonus: 0}, sequence: {controllerPool: "bonus-action", controllerAmount: 1}, outcome: {stabilize: true, counters: true},
    effects: {0: {replaces: true}}, grants: {items: ["Compendium.wildpath.srd-items.Item.a", "Item.b"]}}).definition;
  assert.deepEqual([made.attack.fixedBonus, made.spellDcBonus, made.controllerCosts, made.stabilize, made.counters, made.effects[0].replacesEarlier, made.grantItems.items],
    [7, 0, {allOf: [{capability: "bonus-action", amount: 1}]}, true, true, true, ["Compendium.wildpath.srd-items.Item.a", "Item.b"]]);
  assert.deepEqual([validateActionDefinition(made).ok, builderGaps(made)], [true, []]);
  const back = submit(made, {roll: {fixedBonus: null, dcBonus: null}, sequence: {controllerPool: ""}, outcome: {stabilize: false, counters: false}, effects: {0: {replaces: false}}, grants: {items: []}}).definition;
  assert.deepEqual(back, {...blast, replacesAttack: false, attunement: "", controllerCosts: {}, grantItems: null, save: null, check: null});
  // More than one cost to its controller has no field, and stays.
  const crew = {...blast, controllerCosts: {allOf: [{capability: "action", amount: 1}, {capability: "fuel", amount: 2}]}};
  assert.deepEqual([builderGaps(crew), submit(crew, {sequence: {controllerPool: "", replacesAttack: true}}).definition.controllerCosts], [["controllerCosts"], crew.controllerCosts]);
});

test("every word the Builder tab uses is in the language file", () => {
  const lang = JSON.parse(readFileSync(new URL("../lang/en.json", import.meta.url), "utf8"));
  const template = readFileSync(new URL("../templates/item/builder.hbs", import.meta.url), "utf8");
  const keys = new Set([...template.matchAll(/WILDPATH(?:\.\w+)+/g)].map(([key]) => key));
  for ( const ending of EFFECT_ENDINGS ) keys.add(`WILDPATH.BUILDER.Ending.${ending}`);
  for ( const event of AREA_PERSISTENCE_EVENTS ) keys.add(`WILDPATH.BUILDER.Area.On.${event.replace(".", "_")}`);
  for ( const [group, words] of Object.entries({"Transform.Into": ["NotSet", "form", "target", "revert"], "Transform.Limits": ["NotSet", "self", "number"],
    "Transform.HitPoints": ["NotSet", "temporary", "temporaryKept", "fresh", "form"], "Uses.Target": ["same", "pick", "other"], Issue: ["NoLabel", "NoForm", "NeedsOneTarget"], Section: ["transform", "picks", "uses"], "Summon.Initiative": ["NotSet", "own", "summoner", "none"],
    "Summon.End": SUMMON_ENDINGS, "Summon.Bonus": SUMMON_BONUSES}) ) {
    for ( const word of words ) keys.add(`WILDPATH.BUILDER.${group}.${word}`);
  }
  assert.deepEqual([...keys].filter(key => typeof key.split(".").reduce((node, part) => node?.[part], lang) !== "string"), []);
});

test("a malformed way to pay and a malformed lasting trigger are named in words", () => {
  const {Gap} = JSON.parse(readFileSync(new URL("../lang/en.json", import.meta.url), "utf8")).WILDPATH.BUILDER;
  const gaps = builderGaps({costs: {anyOf: [["action"]]}, area: {persistence: {triggers: ["x"]}}});
  assert.deepEqual(gaps, ["area.persistence.triggers", "costs.anyOf"]);
  assert.deepEqual(gaps.map(gap => Gap[gap.replaceAll(".", "_")]), ["what the lasting area does", "a choice between costs"]);
});

test("damage dice rolled again: a number, a formula, or as many as the charges spent", () => {
  const charm = invented({});
  const rerolls = changes => built(charm, changes).rider;
  assert.deepEqual(rerolls({reroll: {count: "2", damageTypes: "fire, cold"}}), {rerollDamage: {count: 2, damageTypes: ["fire", "cold"]}});
  assert.deepEqual(rerolls({reroll: {count: "prof"}}), {rerollDamage: {count: {type: "proficiency-bonus"}}});
  assert.deepEqual(submit(charm, {reroll: {count: "1d4"}}).errors.map(error => [error.field, error.key]), [["reroll.count", "DiceNotAllowed"]]);
  const spent = built(built(charm, {charges: {pool: "embers", min: 1, max: 3}}), {reroll: {spent: true}});
  assert.deepEqual([spent.rider, spent.configuration[0].effects], [{rerollDamage: {count: "{{charges}}"}}, [{type: "bindChoice"}]]);
  assert.deepEqual(builderGaps(spent), []);
  assert.equal(submit(spent, {}).changed, false);
  assert.deepEqual(built(spent, {charges: {max: 2}}).rider, spent.rider);
  assert.deepEqual(built(spent, {charges: {pool: ""}}).rider, {rerollDamage: {count: 1}}, "no charges to count");
  assert.equal(built(spent, {reroll: {spent: false, count: ""}}).rider, null);
  const other = {...charm, rider: {tags: ["odd"]}};
  assert.deepEqual([builderGaps(other), submit(other, {reroll: {count: "1"}}).definition.rider], [["rider"], {tags: ["odd"], rerollDamage: {count: 1}}]);
});

test("a push from the middle of the area, half as far on a success, growing with the charges spent", () => {
  const start = invented({targeting: {type: "area"}, area: {shape: "radial", size: {value: 10, unit: "ft"}}, save: {ability: "might", dc: {value: 12}}});
  const made = built(start, {push: {distance: 10, fromArea: true, half: true}, charges: {pool: "embers", min: 1, max: 3, push: 5}});
  assert.deepEqual(made.push, {distance: 10, from: "area", half: true});
  assert.deepEqual(made.configuration[0].effects.at(-1), {type: "scalePush", levelChoiceId: made.configuration[0].id, baseLevel: 1, perLevel: 5});
  assert.deepEqual([validateActionDefinition(made).ok, builderGaps(made)], [true, []]);
  assert.deepEqual(built(made, {push: {onSuccess: true}}).push, {distance: 10, from: "area", on: "success"}, "on a success instead: not half");
  const graded = built(start, {push: {distance: 10, success: 5, failedBy: 5, failedDistance: 20, up: 10}});
  assert.deepEqual(graded.push, {distance: 10, success: 5, failedBy: {by: 5, distance: 20}, up: 10});
  assert.deepEqual([validateActionDefinition(graded).ok, builderGaps(graded), built(graded, {push: {up: 5}}).push.success], [true, [], 5]);
  assert.deepEqual(built(start, {push: {up: 15}}).push, {up: 15}, "straight up");
  assert.equal(built(built(start, {push: {up: 15}}), {push: {up: ""}}).push, null);
});

test("own areas ended, an area counted in turns and a push of the user are Builder fields, kept unchanged", () => {
  const base = {schemaVersion: 1, id: "action:t", label: "T", costs: {allOf: []}, targeting: {type: "single", required: true, count: 1}};
  const built = (changes, definition=base) => builderToDefinition(changes, definition);
  const keep = {...base, ends: {ownAreas: ["light"]}, push: {distance: 10, self: true}};
  assert.deepEqual(definitionToBuilder(keep).ends.ownAreaTags, "light");
  const result = changes => { const out = built(changes, keep); return out.definition ?? out; };
  assert.deepEqual(result({ends: {ownAreas: true, ownAreaTags: ""}}).ends, {ownAreas: true});
  assert.equal(result({ends: {ownAreas: false}}).ends ?? null, null);
  assert.deepEqual(result({push: {self: false, distance: 10}}).push, {distance: 10});
  const area = {...base, targeting: {type: "area"}, area: {shape: "radial", size: {value: 10, unit: "ft"}, persistence: {duration: {unit: "turnEnd"}, triggers: []}}};
  assert.equal(definitionToBuilder(area).area.until, "turnEnd");
  const written = changes => { const out = built(changes, area); return (out.definition ?? out).area.persistence.duration; };
  assert.deepEqual(written({area: {concentration: true}}), {unit: "turnEnd", value: 1}, "still its user's next turn");
  assert.deepEqual(written({area: {until: "", rounds: 10}}), {unit: "round", value: 10});
  // Rounds worked out as it is placed are no count of turns.
  area.area.persistence.duration = {unit: "round", value: {type: "multiply", terms: [2, 3]}};
  assert.deepEqual(written({area: {until: "turnEnd"}}), {unit: "turnEnd", value: 1});
});

test("a save chosen before or after its damage and condition counts for both", () => {
  const half = {success: "half", failure: "full"};
  const start = applyActionTemplate({id: "action:chill", label: ""}, "custom");
  const pick = (definition, extra={}) => builderToDefinition({roll: {kind: "save", saveAbility: "fortitude", dc: "13", ...extra}}, definition).definition;
  const rows = definition => addBuilderRow(addBuilderRow(definition, "damage"), "effects");
  for ( const definition of [rows(pick(start)), pick(rows(start))] ) {
    assert.deepEqual(definition.damage[0].saveOutcomePolicy, half);
    assert.equal(definition.effects[0].saveOutcomePolicy, "failure");
  }
  assert.equal("saveOutcomePolicy" in pick(rows(start), {onSuccess: "full"}).damage[0], false, "full damage, said outright");
  // What a success does was changed to full: a second row follows the first.
  const full = submit(pick(rows(start)), {roll: {onSuccess: "full"}}).definition;
  assert.equal("saveOutcomePolicy" in addBuilderRow(full, "damage").damage[1], false);

  // A lasting area's own moments: its row shows the choice only once it has a save.
  const area = addBuilderRow(invented({targeting: {type: "area"}, range: {type: "ranged", normal: {value: 60, unit: "ft"}},
    area: {shape: "radial", size: {value: 20, unit: "ft"}, persistence: {duration: {unit: "round", value: 10}, triggers: []}}}), "triggers");
  const later = row => builderToDefinition({triggers: {0: {save: "fortitude", ...row}}}, area).definition.area.persistence.triggers[0].action.damage[0];
  assert.deepEqual(later({}).saveOutcomePolicy, half);
  assert.equal("saveOutcomePolicy" in later({onSuccess: "full"}), false);
});

test("removing the first damage or healing row keeps what a higher slot adds", () => {
  for ( const [section, field, type] of [["damage", "upcast", "scaleDamage"], ["healing", "healing", "scaleHealing"]] ) {
    const spell = addBuilderRow(applyActionTemplate({id: "action:bolt", label: ""}, "custom"), section);
    const scaled = addBuilderRow(submit({...spell, tags: ["spell"]}, {slot: {level: 1, [field]: "1d6"}}).definition, section);
    const scale = definition => definition.configuration[0].effects.find(effect => effect.type === type);
    assert.deepEqual(scale(scaled).componentIds, [`${section}-1`]);
    const left = removeBuilderRow(scaled, section, 0);
    assert.deepEqual(scale(left).componentIds, [`${section}-2`]);
    assert.deepEqual(builderGaps(left), []);
    assert.deepEqual(scale(removeBuilderRow(scaled, section, 1)), scale(scaled), "another row went");
    assert.equal(scale(removeBuilderRow(left, section, 0)), undefined, "nothing left to grow");
  }
});

test("a removed damage row leaves the other row's own slot scaling as it was", () => {
  const strike = JSON.parse(readFileSync(new URL("../packs/_source/srd-items/flame-strike-phbsplFlameStrik.json", import.meta.url), "utf8")).system.definition;
  const scales = definition => definition.configuration.flatMap(entry => entry.effects ?? []).filter(effect => effect.type === "scaleDamage");
  assert.equal(scales(strike).length, 2);
  for ( const [removed, kept] of [[0, 1], [1, 0]] )
    assert.deepEqual(scales(removeBuilderRow(strike, "damage", removed)), [scales(strike)[kept]], `without row ${removed}`);
});

test("a save chosen while the sheet holds a mistake still halves damage, unless the form says otherwise", () => {
  const view = {roll: {kind: "none", onSuccess: "full"}, triggers: [{save: "", onSuccess: "full"}, {save: "agility", onSuccess: "full"}]};
  const shown = submitted => withBuilderDraft(view, submitted);
  assert.equal(shown({roll: {kind: "save"}}).roll.onSuccess, "half");
  assert.equal(shown({roll: {kind: "save", onSuccess: "full"}}).roll.onSuccess, "full");
  assert.equal(shown({roll: {kind: "attack"}}).roll.onSuccess, "full");
  assert.deepEqual(shown({triggers: {0: {save: "wits"}, 1: {save: "wits"}}}).triggers.map(row => row.onSuccess), ["half", "full"]);
});

test("a lasting area out of sight until found (a rune, a trap) is a field, for a placed area alone", () => {
  const lasting = invented({area: {shape: "radial", size: {value: 10, unit: "ft"}, persistence: {duration: {value: 1, unit: "minute"}, triggers: []}},
    targeting: {type: "area"}});
  const rune = built(lasting, {area: {hidden: true}});
  assert.equal(rune.area.persistence.hidden, true);
  assert.equal(definitionToBuilder(rune).area.hidden, true);
  assert.equal("hidden" in built(rune, {area: {hidden: false}}).area.persistence, false);
  assert.equal("hidden" in submit(rune, {area: {shape: "emanation"}}).definition.area.persistence, false, "one around a creature is seen with it");
});

test("a contest's skills are a field: they stand in for the DC, keep what else the contest has, and need one target", () => {
  const shove = invented({check: {skill: "athletics", dc: {type: "fixed", value: 13}}});
  const contest = built(shove, {roll: {contest: "Athletics, acrobatics"}});
  assert.deepEqual(contest.check, {skill: "athletics", contest: {skills: ["athletics", "acrobatics"]}});
  assert.equal(definitionToBuilder(contest).roll.contest, "athletics, acrobatics");
  assert.deepEqual(submit(shove, {roll: {contest: "Sleight of Hand"}}).definition.check.contest.skills, ["sleight-of-hand"]);
  const more = {...contest, check: {...contest.check, contest: {...contest.check.contest, incapacitatedFails: true}}};
  assert.deepEqual(submit(more, {roll: {contest: "acrobatics"}}).definition.check.contest, {skills: ["acrobatics"], incapacitatedFails: true});
  const tied = built(contest, {roll: {contestTie: "nobody"}});
  assert.deepEqual([tied.check.contest.tie, definitionToBuilder(tied).roll.contestTie, "tie" in built(tied, {roll: {contestTie: "opponent"}}).check.contest], ["nobody", "nobody", false]);
  const against = built(shove, {roll: {dc: "target passive perception"}});
  assert.deepEqual([against.check.dc.against, against.check.dc.value, definitionToBuilder(against).roll.dc ?? definitionToBuilder(against).dc], ["passive.perception", undefined, "target passive perception"]);
  assert.equal("against" in built(against, {roll: {dc: "12"}}).check.dc, false);
  const back = built(contest, {roll: {contest: ""}}).check;
  assert.deepEqual([back.contest, back.dc], [undefined, {value: 13}], "a DC again");
  const warned = definition => builderIssues(definition).some(issue => issue.key === "ContestNeedsTarget");
  assert.deepEqual([warned(contest), warned({...contest, targeting: {...contest.targeting, count: 2}}), warned(shove)], [false, true, false]);
});
