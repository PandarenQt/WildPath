import {test} from "node:test";
import assert from "node:assert/strict";
import {readdirSync, readFileSync} from "node:fs";

// Only the globals needed to import the real Actor class; no Foundry schema emulation.
globalThis.Actor = class {};
globalThis.foundry = {
  data: {fields: {}, ActiveEffectTypeDataModel: class {}},
  utils: {isEmpty: value => Object.keys(value).length === 0}
};
Math.clamp = (value, min, max) => Math.min(Math.max(value, min), max);
const {default: WildPathActor} = await import("../module/documents/actor.mjs");

const read = pack => readdirSync(new URL(`../packs/_source/${pack}/`, import.meta.url)).filter(file => file.endsWith(".json"))
  .map(file => JSON.parse(readFileSync(new URL(`../packs/_source/${pack}/${file}`, import.meta.url), "utf8")));
const ITEMS = read("srd-items");
const CLASSES = read("srd-classes");

/** A creature with these class levels, everything its classes grant by then (their real pack Items) and `more` by name. */
function character(levels, more=[]) {
  const ids = new Set();
  const items = Object.entries(levels).map(([name, level]) => {
    const found = CLASSES.find(entry => (entry.type === "class") && (entry.name === name));
    for ( const step of found.system.advancement ) if ( (step.type === "grant") && (step.level <= level) ) {
      for ( const uuid of step.items ) ids.add(uuid.split(".").pop());
    }
    return {...found, id: found._id, system: {...found.system, levels: level}};
  });
  const granted = ITEMS.filter(item => ids.has(item._id) || more.includes(item.name));
  items.push(...granted.map(item => ({...item, id: item._id})));
  return Object.assign(Object.create(WildPathActor.prototype), {id: "hero", uuid: "Actor.hero", type: "character", items, effects: [],
    statuses: new Set(), system: {pools: [], classes: Object.entries(levels).map(([name, level]) => ({id: name.toLowerCase(), name, level}))},
    allApplicableEffects: () => []});
}
const uses = (actor, pool) => actor.getGrantedResources().filter(grant => grant.id === pool).reduce((total, grant) => total + grant.maximum, 0);
const extra = (levels, more) => uses(character(levels, more), "extra-attack");

test("extra attacks from the real class Items: a Fighter's grow at 11 and 20, two classes' Extra Attack counts once", () => {
  assert.deepEqual([4, 5, 11, 20].map(level => extra({Fighter: level})), [0, 1, 2, 3]);
  assert.equal(extra({Fighter: 5, Barbarian: 5}), 1);
  assert.equal(extra({Fighter: 11, Barbarian: 5}), 2);
});

test("Thirsting Blade is an Extra Attack, which another class's does not add to; Devouring Blade makes it two", () => {
  assert.equal(extra({Warlock: 5}, ["Thirsting Blade"]), 1);
  assert.equal(extra({Warlock: 12}, ["Thirsting Blade", "Devouring Blade"]), 2);
  assert.equal(extra({Fighter: 5, Warlock: 5}, ["Thirsting Blade"]), 1);
});

test("one pool granted by two classes has the larger maximum, whichever is listed first; one granted by three Actions is one", () => {
  assert.equal(uses(character({Cleric: 2, Paladin: 11}), "channel-divinity"), 3);
  assert.equal(uses(character({Paladin: 11, Cleric: 2}), "channel-divinity"), 3);
  assert.equal(uses(character({Cleric: 6, Paladin: 3}), "channel-divinity"), 3);
  assert.equal(uses(character({Monk: 5}), "monk-s-focus"), 5);
});
