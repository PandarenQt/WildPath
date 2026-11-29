import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {convertItem, piecesOf} from "../scripts/content/dnd5e-to-wildpath.mjs";
import {validateActionDefinition} from "../module/helpers/action-definitions.mjs";
import {resolveActionConfiguration} from "../module/helpers/action-configuration.mjs";
import {assertReads} from "./fixtures/converter-reads.mjs";

// Gap-analysis multi-area: several lasting areas placed by one Action (a Ring of Shooting Stars' Lightning Spheres).
const SPRINGS = "The first time the sphere comes within 5 feet of a creature other than you that isn't behind Total Cover, the sphere"
  + " discharges lightning at that creature and disappears.";
const BY_COUNT = "On a failed save, the creature takes Lightning damage based on the number of spheres you created, as shown in the"
  + " following table.";
const LIGHT = "Each sphere sheds Dim Light in a 30-foot radius.";

test("piecesOf: pieces springing once on the first creature they come near, their damage by how many were made and their light", () => {
  assertReads(piecesOf, {
    reads: [{name: "Ring of Shooting Stars", text: `${LIGHT} ${SPRINGS} ${BY_COUNT}`,
      expected: {reach: 5, notSource: true, pieces: "spheres", damageType: "lightning", light: 30}},
    {name: "homebrew, anyone, no table nor light", text: "The first time the mote comes within 10 feet of a creature, it bursts and disappears.",
      expected: {reach: 10, notSource: false, pieces: "motes"}},
    {name: "another piece's light is not its own", text: `Each torch sheds Dim Light in a 20-foot radius. ${SPRINGS}`,
      expected: {reach: 5, notSource: true, pieces: "spheres"}}],
    misses: [{name: "a moved area without springing (Flaming Sphere)", text: "As a Bonus Action, you can move the sphere up to 30 feet."},
      {name: "a glyph (Symbol)", text: "Once triggered, the glyph glows, filling a 60-foot-radius Sphere with Dim Light for 10 minutes."},
      {name: "not disappearing", text: "The first time the sphere comes within 5 feet of a creature, it sheds light."}]});
});

const utility = data => ({_id: "actPieces0000001", type: "utility", name: "Create Lightning Spheres", sort: 0,
  activation: {type: "action", override: false}, range: {value: "120", units: "ft", override: false},
  duration: {units: "minute", value: "1", concentration: true, override: false},
  target: {override: false, template: {type: "square", size: "5", units: "ft", count: "@scaling"}, affects: {}},
  consumption: {targets: [], scaling: {allowed: true, max: "4"}}, effects: [], ...data});
const save = {_id: "actPiecesSave001", type: "save", name: "Lightning Sphere Save", sort: 0, activation: {type: "", override: false},
  range: {override: false, units: "self"}, target: {override: false, template: {}, affects: {}}, consumption: {targets: []}, effects: [],
  damage: {parts: [], onSave: "half"}, save: {ability: "dex", dc: {calculation: "", formula: "15"}}};
const TABLE = "<table><tbody><tr><td>1</td><td>[[/damage 4d12 lightning]]</td></tr><tr><td>3</td><td>[[/damage 2d6 lightning]]</td></tr>"
  + "<tr><td>2</td><td>[[/damage 5d4 lightning]]</td></tr><tr><td>4</td><td>[[/damage 2d4 lightning]]</td></tr></tbody></table>";
const ring = ({text=`<p>${LIGHT}</p><p>As a Bonus Action, you can move each sphere up to 30 feet. ${SPRINGS} ${BY_COUNT}</p>${TABLE}`,
  activityData={}}={}) => convertItem({_id: "testPiecesRing01", name: "Test Ring", type: "equipment", img: "icons/svg/item-bag.svg",
  system: {source: {license: "CC-BY-4.0", rules: "2024", book: ""}, identifier: "test-ring", properties: ["mgc"],
    description: {value: text}, activities: {a: utility(activityData), b: save}}}).items;

test("a use placing several springing pieces converts to a lasting area its count bound to a chosen number, and each moved by one Move", () => {
  const items = ring();
  const placing = items.find(item => item.system.definition?.area);
  const definition = placing.system.definition;
  assert.equal(validateActionDefinition(definition).ok, true, JSON.stringify(validateActionDefinition(definition).errors));
  const {area, configuration, targeting, range} = definition;
  assert.deepEqual([targeting, range.normal.value, area.shape, area.size.value], [{type: "area"}, 120, "radial", 5]);
  assert.deepEqual(configuration, [{id: "pieces", type: "number", label: "Spheres", required: true, min: 1, max: 4,
    effects: [{type: "bindChoice"}]}]);
  const {count, concentration, duration, light, budget, triggers: [trigger]} = area.persistence;
  assert.deepEqual([count, concentration, duration, light, budget, trigger.on], ["{{pieces}}", true, {unit: "round", value: 10}, {dim: 30},
    {springs: 1}, ["area.entered"]]);
  assert.deepEqual([trigger.action.save, trigger.action.targeting], [{ability: "agility", dc: {value: 15}},
    {type: "single", notSelf: true}]);
  // Three chosen: the damage is the table's row for 3.
  const chosen = resolveActionConfiguration({definition, actorSystem: {resources: {action: {value: 1, max: 1}}}, choices: {pieces: 3}});
  assert.equal(chosen.ok, true, JSON.stringify(chosen.errors));
  const bound = chosen.configuration.effectiveDefinition.area.persistence;
  assert.deepEqual([bound.count, bound.triggers[0].action.damage[0].expression.key, bound.triggers[0].action.damage[0].saveOutcomePolicy],
    [3, {type: "constant", value: 3}, {success: "half", failure: "full"}]);
  assert.deepEqual(bound.triggers[0].action.damage[0].expression.rows["3"], {type: "dice", number: 2, faces: 6});
  const move = items.find(item => item.system.definition?.moveArea);
  assert.deepEqual([move.system.definition.moveArea, move.system.definition.costs.allOf], [{of: definition.id, distance: 30, each: true},
    [{capability: "bonus-action", amount: 1}]]);
  assert.ok(!items.flatMap(item => item.flags.wildpath.conversion.notes).some(note => note.includes("Lightning Sphere Save")),
    "its save is the pieces' trigger, not a passive note");
});

test("without a chosen count, or with damage by number but no table, the pieces are not read", () => {
  const plain = list => list.every(item => !item.system.definition?.area && !item.system.definition?.moveArea);
  assert.ok(plain(ring({activityData: {consumption: {targets: [], scaling: {allowed: false}}}})), "no scaling: a single use");
  assert.ok(plain(ring({activityData: {target: {override: false, template: {type: "square", size: "5", units: "ft", count: "1"}, affects: {}}}})),
    "a template count that is not the scaling");
  assert.ok(plain(ring({text: `<p>${SPRINGS} ${BY_COUNT}</p>`})), "damage by number with no table");
});

test("the SRD Ring of Shooting Stars places its spheres and moves each with one Bonus Action", () => {
  const read = name => JSON.parse(readFileSync(new URL(`../packs/_source/srd-items/${name}.json`, import.meta.url), "utf8"));
  const spheres = read("ring-of-shooting-stars-create-lightning-spheres-3ekh4lbxpk1d0000");
  assert.equal(spheres.system.definition.area.persistence.count, "{{pieces}}");
  assert.equal(validateActionDefinition(spheres.system.definition).ok, true);
  assert.ok(!read("ring-of-shooting-stars-dmgRingOfShootin").flags.wildpath.conversion.notes.some(note => note.includes("Lightning Sphere")));
});
