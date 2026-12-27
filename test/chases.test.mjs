import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync, readdirSync} from "node:fs";
import {afterChaseAction, freeDashes} from "../module/applications/chases.mjs";
import {normalizeActionDefinition} from "../module/helpers/action-definitions.mjs";
import {commonAction} from "../module/helpers/common-actions.mjs";

const COMMON_DASH = commonAction({}, "dash").system.definition;

test("in a chase, Dashes past 3 + Fortitude modifier take a DC 10 check or give Exhaustion", async () => {
  assert.deepEqual([freeDashes({system: {abilities: {fortitude: {value: 14}}}}), freeDashes({system: {abilities: {fortitude: {value: 2}}}})], [5, 0]);
  const toggled = [];
  const rolls = [{total: 12}, {total: 4}];
  const actor = {uuid: "Actor.runner", flags: {wildpath: {}}, system: {abilities: {fortitude: {value: 10}}},
    setFlag: async (scope, key, value) => { actor.flags.wildpath[key] = value; }, rollTest: async () => rolls.shift(),
    toggleCondition: async id => toggled.push(id)};
  const game = {user: {isGM: true, id: "gm"}, users: {activeGM: {id: "gm"}}, combat: {flags: {wildpath: {chase: true}}, combatants: [{actor: {uuid: "Actor.runner"}}]}};
  const dash = () => afterChaseAction({options: {actor}, state: {actionDefinition: normalizeActionDefinition(COMMON_DASH)}}, {game});
  const results = [];
  for ( let i = 0; i < 5; i++ ) results.push(await dash());
  assert.deepEqual(results.map(result => [result.dashes, result.free, result.failed]),
    [[1, true, undefined], [2, true, undefined], [3, true, undefined], [4, false, false], [5, false, true]]);
  assert.deepEqual(toggled, ["exhaustion"]);
  assert.equal(await afterChaseAction({options: {actor}, state: {actionDefinition: COMMON_DASH}},
    {game: {...game, combat: {flags: {}}}}), null, "not in a chase");
});

test("in a chase every Action that Dashes counts, whatever its id; one that Dashes nobody, another creature or half a Speed doesn't", async () => {
  const actor = {uuid: "Actor.rogue", flags: {}, system: {abilities: {fortitude: {value: 10}}}, setFlag: async () => {}};
  const game = {user: {isGM: true, id: "gm"}, users: {activeGM: {id: "gm"}}, combat: {flags: {wildpath: {chase: true}}, combatants: [{actor}]}};
  const counted = async definition => (await afterChaseAction({options: {actor}, state: {actionDefinition: normalizeActionDefinition(definition)}}, {game}))?.dashes ?? 0;
  const folder = new URL("../packs/_source/srd-items/", import.meta.url);
  const files = readdirSync(folder);
  const pack = name => JSON.parse(readFileSync(new URL(files.find(file => file.startsWith(`${name}-`)), folder), "utf8")).system.definition;
  for ( const name of ["cunning-action-dash", "monk-s-focus-step-of-the-wind", "heightened-focus-step-of-the-wind", "expeditious-retreat"] ) {
    assert.equal(await counted(pack(name)), 1, name);
  }
  assert.equal(await counted(commonAction({}, "dodge").system.definition), 0);
  const half = structuredClone(COMMON_DASH);
  half.effects[0].ruleElements[0].data.value = 0.5;
  assert.equal(await counted(half), 0, "half its Speed is a move, not a Dash");
  assert.equal(await counted({...COMMON_DASH, targeting: {type: "single", required: true, count: 1}}), 0, "another creature's");
});
