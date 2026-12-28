import {test} from "node:test";
import assert from "node:assert/strict";
import {createActorSheetViewModel} from "../module/helpers/character-sheet-view-models.mjs";
import {actionBarContext} from "../module/helpers/action-bar-context.mjs";
import {srdItem} from "./fixtures/packed.mjs";

function system({action=1, focus=2}={}) {
  return {
    abilities: {
      might: {value: 18},
      wits: {value: 12}
    },
    resources: {
      health: {value: 8, max: 10},
      action: {value: action, max: 1},
      bonus: {value: 1, max: 1},
      reaction: {value: 1, max: 1},
      movement: {value: 30, max: 30}
    },
    pools: [
      {id: "focus", label: "Focus", value: focus, max: 3, recovery: "shortRest"}
    ],
    biography: ""
  };
}

test("the sheet lists Actions in the bar's groups, unprepared spells under their level, and an effect's time left", () => {
  const action = (id, definition={}, {prepared=true, flags={}}={}) => ({id, type: "action", name: id, activationCost: {allOf: [{capability: "action", amount: 1}]},
    system: {activationCost: {allOf: [{capability: "action", amount: 1}]}, definition, prepared}, flags});
  const spell = (id, level, more) => action(id, {tags: ["spell"], metadata: {spellLevel: level}}, more);
  const model = createActorSheetViewModel({actor: {id: "a", name: "Wiz", type: "character", system: system()},
    items: [action("strike"), spell("light", 0), spell("shield", 1), spell("sleep", 1, {prepared: false}), {id: "wand", type: "gear", name: "Wand"},
      {id: "fighter", type: "class", name: "Fighter"}, action("second-wind", {}, {flags: {wildpath: {grantedBy: "fighter"}}}),
      spell("wand-bolt", 3, {flags: {wildpath: {grantedBy: "wand"}}})],
    effects: [{id: "bless", name: "Bless", isTemporary: true, duration: {remaining: 4, label: "4 Rounds"}}, {id: "old", name: "Old"}]});
  assert.deepEqual(model.actionGroups.map(group => [group.id, group.items.map(item => item.id)]),
    [["action", ["second-wind", "strike"]], ["spell-0", ["light"]], ["spell-1", ["shield", "sleep"]], ["items", ["wand-bolt"]]]);
  assert.equal(model.actionGroups.flatMap(group => group.items).length, model.actionItems.length, "every Action once");
  assert.deepEqual(model.effects.map(effect => effect.remaining), ["4 Rounds", null]);
});

test("actor sheet view model groups sheet content for navigation", () => {
  const model = createActorSheetViewModel({
    actor: {id: "actor-a", name: "Rook", type: "character", img: "rook.webp", system: system()},
    items: [
      {id: "sword", type: "gear", name: "Sword"},
      {id: "second-wind", type: "feature", name: "Second Wind"},
      {id: "strike", type: "action", name: "Strike", activationCost: {allOf: []}},
      {id: "note", type: "lore", name: "Old Note"}
    ],
    effects: [{id: "haste", name: "Haste"}],
    statuses: new Set(["poisoned"]),
    abilityLabels: {might: {label: "Might"}, wits: {label: "Wits"}},
    conditionDefinitions: [
      {id: "poisoned", name: "Poisoned"},
      {id: "prone", name: "Prone"}
    ]
  });

  assert.equal(model.actor.ref, "actor:actor-a");
  assert.equal(model.header.health.value, 8);
  assert.equal(model.abilities.find(ability => ability.key === "might").modifier, 4);
  assert.deepEqual(model.actionItems.map(item => item.id), ["strike"]);
  assert.deepEqual(model.featureItems.map(item => item.id), ["second-wind"]);
  assert.deepEqual(model.gearItems.map(item => item.id), ["sword"]);
  assert.deepEqual(model.otherItems.map(item => item.id), ["note"]);
  assert.equal(model.conditions.find(condition => condition.id === "poisoned").active, true);
  assert.equal(model.summary.effectCount, 1);
  assert.deepEqual(model.sections.map(section => section.id), ["overview", "actions", "inventory", "effects", "biography"]);
});

test("actor sheet view model exposes action availability without sheet rules", () => {
  const model = createActorSheetViewModel({
    actor: {id: "actor-a", system: system({action: 0})},
    items: [
      {id: "strike", type: "action", name: "Strike", activationCost: {allOf: [{capability: "action", amount: 1}]}}
    ]
  });

  assert.equal(model.actionItems[0].availability.enabled, false);
  assert.equal(model.actionItems[0].availability.code, "INSUFFICIENT_RESOURCE");
  assert.equal(model.actionItems[0].availability.reason, "WILDPATH.SHEET.Availability.Spent");
});

test("actor sheet view model renders custom resources without hardcoded slots", () => {
  const model = createActorSheetViewModel({
    actor: {id: "actor-a", system: system({focus: 1})},
    items: [
      {id: "focus-burst", type: "action", name: "Focus Burst", activationCost: {allOf: [{capability: "focus", amount: 1}]}}
    ]
  });

  assert.deepEqual(model.pools.map(pool => pool.id), ["focus"]);
  assert.equal(model.pools[0].label, "Focus");
  assert.equal(model.actionItems[0].availability.enabled, true);
  assert.equal(model.actionItems[0].availability.defaultPaymentOptionId, "payment-1");
});

test("the sheet header shows AC, level or threat, every non-walking Speed, and death saves while dying", () => {
  const dying = {...system(), defenses: {ac: {value: 15}}, details: {level: 4}, speeds: {walk: 30, fly: 60},
    deathSaves: {successes: 1, failures: 2}, dyingMode: "deathSaves"};
  dying.resources.health.value = 0;
  const {header} = createActorSheetViewModel({actor: {id: "a", type: "character"}, system: dying});
  assert.deepEqual([header.ac, header.level, header.threat], [15, 4, null]);
  assert.deepEqual(header.speeds, [{mode: "fly", distance: 60, label: "WILDPATH.SHEET.Speed.Fly"}]);
  assert.deepEqual([header.deathSaves.successPips, header.deathSaves.failurePips], [[true, false, false], [true, true, false]]);
  assert.equal(header.dyingMode, "deathSaves");
  const healthy = createActorSheetViewModel({actor: {id: "b"}, system: {...system(), deathSaves: {successes: 0, failures: 0}}});
  assert.equal(healthy.header.deathSaves, null, "no death saves while standing");
});

test("stacking conditions show their level", () => {
  const view = createActorSheetViewModel({actor: {id: "a"}, system: system(), statuses: new Set(["exhaustion"]),
    effects: [{id: "e", system: {type: "exhaustion", level: 3}}],
    conditionDefinitions: [{id: "exhaustion", stacking: true}, {id: "prone"}]});
  assert.deepEqual(view.conditions.map(entry => [entry.id, entry.active, entry.stacking, entry.level]),
    [["exhaustion", true, true, 3], ["prone", false, false, null]]);
});

test("gear rows show equipped, quantity and weight; the header shows the effective AC over the base", () => {
  const model = createActorSheetViewModel({
    actor: {id: "actor-g", name: "Pack", type: "character", system: {...system(), defenses: {ac: {value: 12}}}},
    items: [
      {id: "shield", type: "gear", name: "Shield", system: {active: true, quantity: 1, weight: 6}},
      {id: "torch", type: "gear", name: "Torch", system: {active: false, quantity: 5, weight: 1}},
      {id: "rope", type: "gear", name: "Rope", system: {quantity: 1, weight: 5.5}}
    ],
    effectiveAc: 14
  });
  assert.deepEqual(model.gearItems.map(item => [item.name, item.active, item.quantity, item.weight]),
    [["Rope", true, 1, 5.5], ["Shield", true, 1, 6], ["Torch", false, 5, 1]]);
  assert.equal(model.summary.carriedWeight, 16.5, "everything carried counts, equipped or not");
  assert.deepEqual([model.header.ac, model.header.baseAc], [14, 12]);
  assert.deepEqual([createActorSheetViewModel({actor: {system: {defenses: {ac: {value: 11}}}}}).header.ac], [11],
    "without an effective AC the stored one shows");
});

test("a cantrip another replaced, switched off, is shown so on the sheet and left off the action bar", () => {
  const cantrip = {...srdItem("ray-of-frost-"), id: "ray"};
  const actor = {id: "mage", name: "Mage", items: [cantrip], effects: [], system: system()};
  const shown = () => {
    const view = createActorSheetViewModel({actor}).actionItems[0].availability;
    return [view.enabled, view.reason, actionBarContext({actor}).groups.flatMap(group => group.actions).length];
  };
  assert.deepEqual(shown(), [true, "WILDPATH.SHEET.Availability.Ready", 1]);
  cantrip.system = {...cantrip.system, active: false};
  assert.deepEqual(shown(), [false, "WILDPATH.SHEET.Unequipped", 0], "a weapon put down");
  cantrip.flags = {wildpath: {replaced: {atLevel: 5}}};
  assert.deepEqual(shown(), [false, "WILDPATH.SHEET.Replaced", 0]);
});

test("an Action row is ready only when the action bar's button is: a spent slot, an unequipped item and a Forbid say why", async () => {
  const fireball = {...srdItem("fireball-phb"), id: "fireball"};
  const wand = {id: "wand", type: "gear", name: "Wand", system: {active: false}};
  const zap = {id: "zap", type: "action", name: "Zap", flags: {wildpath: {grantedBy: "wand"}},
    system: {definition: {schemaVersion: 1, id: "action:zap", label: "Zap", costs: {allOf: [{capability: "action", amount: 1}]}}}};
  const actor = {id: "mage", name: "Mage", items: [fireball, wand, zap], effects: [], system: {...system(),
    pools: [{id: "spell-slot.3", label: "3rd-level slot", value: 0, max: 1}]}};
  const rows = () => Object.fromEntries(createActorSheetViewModel({actor}).actionItems
    .map(item => [item.id, [item.availability.enabled, item.availability.reason, item.availability.reasonData?.name ?? null]]));
  assert.deepEqual(rows(), {fireball: [false, "WILDPATH.ACTIONBAR.Reason.Spent", "3rd-level slot"],
    zap: [false, "WILDPATH.ACTIONBAR.Reason.ItemNotReady", "Wand"]});
  assert.deepEqual(createActorSheetViewModel({actor: {...actor, system: {...actor.system, pools: [{id: "spell-slot.4", max: 0, value: 0},
    ...actor.system.pools]}}}).pools.map(({id, index}) => [id, index]), [["spell-slot.3", 1]], "no row for slots its level gives none of");
  actor.system.pools[0].value = 1;
  wand.system.active = true;
  assert.deepEqual(rows(), {fireball: [true, "WILDPATH.SHEET.Availability.Ready", null], zap: [true, "WILDPATH.SHEET.Availability.Ready", null]});
  actor.forbiddingRule = definition => (definition?.tags?.includes("spell") ? {name: "Silenced", reason: "WILDPATH.REFUSAL.Forbidden"} : null);
  const silenced = createActorSheetViewModel({actor}).actionItems.find(item => item.id === "fireball").availability;
  assert.deepEqual([silenced.enabled, silenced.reason, silenced.reasonData], [false, "WILDPATH.REFUSAL.Forbidden", {name: "Mage", by: "Silenced"}]);
});
