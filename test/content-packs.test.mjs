import {test} from "node:test";
import assert from "node:assert/strict";
import {mkdtempSync, readdirSync, readFileSync, rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {compilePack, extractPack} from "@foundryvtt/foundryvtt-cli";
import {validateActionDefinition, validateCarriedArea} from "../module/helpers/action-definitions.mjs";
import {coreIcons} from "../scripts/content/packs.mjs";
import {normalizeRuleElementType, RULE_ELEMENT_TYPES} from "../module/helpers/rule-elements.mjs";

const SOURCE = "packs/_source";
const folders = new Map();
/** A pack's documents, read once: the tests only look at them. */
const sources = name => {
  if ( !folders.has(name) ) folders.set(name, readdirSync(join(SOURCE, name)).map(file => JSON.parse(readFileSync(join(SOURCE, name, file), "utf8"))));
  return folders.get(name);
};

test("every built-in pack source folder is declared in system.json at the path the build writes", () => {
  const declared = JSON.parse(readFileSync("system.json", "utf8")).packs ?? [];
  for ( const name of readdirSync(SOURCE) ) {
    assert.deepEqual(declared.filter(pack => pack.name === name).map(pack => [pack.path, pack.system]),
      [[`packs/${name}`, "wildpath"]], name);
  }
});

test("every Action in the built-in pack is a valid Action Item with a stable, unique identity", () => {
  const items = sources("actions");
  assert.ok(items.length >= 9);
  assert.equal(new Set(items.map(item => item._id)).size, items.length, "unique Document ids");
  assert.equal(new Set(items.map(item => item.system.definition.id)).size, items.length, "unique definition ids");
  for ( const item of items ) {
    assert.match(item._id, /^[a-zA-Z0-9]{16}$/, item.name);
    assert.equal(item._key, `!items!${item._id}`, item.name);
    assert.equal(item.type, "action", item.name);
    const validation = validateActionDefinition(item.system.definition);
    assert.equal(validation.ok, true, `${item.name}: ${JSON.stringify(validation.errors)}`);
  }
});

test("the Foundry CLI compiles the sources into a LevelDB pack that reads back unchanged", async t => {
  const scratch = mkdtempSync(join(tmpdir(), "wildpath-pack-"));
  t.after(() => rmSync(scratch, {recursive: true, force: true}));
  await compilePack(join(SOURCE, "actions"), join(scratch, "actions"));
  await extractPack(join(scratch, "actions"), join(scratch, "extracted"));
  const read = readdirSync(join(scratch, "extracted")).map(file => JSON.parse(readFileSync(join(scratch, "extracted", file), "utf8")));
  const byId = items => Object.fromEntries(items.map(({_id, name, system}) => [_id, {name, definition: system.definition}]));
  assert.deepEqual(byId(read), byId(sources("actions")));
});

test("the SRD 5.2 packs hold only CC-BY-4.0 content as valid WildPath Documents with unique ids", () => {
  const licensed = document => assert.deepEqual([document.flags.wildpath.source.license, document.flags.wildpath.source.book],
    ["CC-BY-4.0", "SRD 5.2"], document.name);
  const items = sources("srd-items");
  assert.ok(items.length >= 5);
  for ( const item of items ) {
    assert.match(item._id, /^[a-zA-Z0-9]{16}$/, item.name);
    assert.equal(item._key, `!items!${item._id}`, item.name);
    licensed(item);
    if ( item.type !== "action" ) continue;
    const validation = validateActionDefinition(item.system.definition);
    assert.equal(validation.ok, true, `${item.name}: ${JSON.stringify(validation.errors)}`);
  }
  assert.equal(new Set(items.map(item => item._id)).size, items.length, "unique Item ids");
  for ( const actor of sources("srd-creatures") ) {
    assert.equal(actor._key, `!actors!${actor._id}`, actor.name);
    // Creatures, and the vehicles (vehicles-and-mythic.md).
    assert.ok(["npc", "vehicle"].includes(actor.type), actor.name);
    licensed(actor);
    for ( const item of actor.items ) {
      assert.equal(item._key, `!actors.items!${actor._id}.${item._id}`, `${actor.name}: ${item.name}`);
      if ( item.type === "action" ) assert.equal(validateActionDefinition(item.system.definition).ok, true, `${actor.name}: ${item.name}`);
    }
  }
});

// A CarriedArea rule's handler checks its shape only (rule-elements.mjs): the full check runs here over every pack Item, its
// effects and each creature's Items, as the areas adapter's ownAreas runs it before it makes anything.
test("every CarriedArea rule in the packs is a valid carried area", () => {
  const items = [...sources("srd-items"), ...sources("actions"), ...sources("srd-classes"), ...sources("srd-creatures").flatMap(actor => actor.items ?? [])];
  const rules = items.flatMap(item => [item, ...(item.effects ?? [])].flatMap(owner => (owner.system?.ruleElements ?? [])
    .filter(rule => normalizeRuleElementType(rule?.type) === RULE_ELEMENT_TYPES.CARRIED_AREA).map(rule => [`${item.name}: ${rule.id}`, rule])));
  for ( const [name, rule] of rules ) {
    const validation = validateCarriedArea(rule);
    assert.equal(validation.ok, true, `${name}: ${JSON.stringify(validation.errors)}`);
  }
});

test("the SRD creatures compile with their Actions and read back unchanged", async t => {
  const scratch = mkdtempSync(join(tmpdir(), "wildpath-srd-"));
  t.after(() => rmSync(scratch, {recursive: true, force: true}));
  await compilePack(join(SOURCE, "srd-creatures"), join(scratch, "srd-creatures"));
  await extractPack(join(scratch, "srd-creatures"), join(scratch, "extracted"));
  const read = readdirSync(join(scratch, "extracted")).map(file => JSON.parse(readFileSync(join(scratch, "extracted", file), "utf8")));
  const shape = actors => Object.fromEntries(actors.map(actor => [actor._id, {system: actor.system,
    items: Object.fromEntries(actor.items.map(item => [item._id, item.system]))}]));
  assert.deepEqual(shape(read), shape(sources("srd-creatures")));
});

test("every option of an effect choice in the packs keeps something its Action has", () => {
  const missing = [];
  for ( const pack of ["actions", "srd-items", "srd-creatures"] ) for ( const document of sources(pack) ) {
    for ( const item of document.items ?? [document] ) {
      const {configuration=[], ...rest} = item.system?.definition ?? {};
      // Its effects, damage and area triggers alike (Conjure Celestial's lights, Prismatic Spray's rays).
      const ids = new Set([...JSON.stringify(rest).matchAll(/"id":"([^"]+)"/gu)].map(([, id]) => id));
      for ( const effect of configuration.flatMap(choice => choice.effects ?? []).filter(effect => effect.type === "keepEffect") ) {
        missing.push(...[...effect.effectIds, ...Object.values(effect.keep ?? {}).flat()].filter(id => !ids.has(id))
          .map(id => `${document.name} / ${item.name}: ${id}`));
      }
    }
  }
  assert.deepEqual(missing, []);
  // Three duplicates are one effect of three levels: nothing to choose.
  const mirror = sources("srd-items").find(item => item._id === "phbsplMirrorImag").system.definition;
  assert.deepEqual([mirror.effects.map(effect => effect.levels), mirror.configuration.map(choice => choice.id)], [[3], ["spell-slot"]]);
});

test("no built-in pack names a file of the dnd5e system, whose icons read as Foundry's own", () => {
  for ( const pack of readdirSync(SOURCE) ) {
    for ( const file of readdirSync(join(SOURCE, pack)) ) assert.doesNotMatch(readFileSync(join(SOURCE, pack, file), "utf8"), /systems\/dnd5e\//u, `${pack}/${file}`);
  }
  assert.equal(coreIcons('{"img": "systems/dnd5e/icons/spell-tiers/spell3.webp"}'), '{"img": "icons/svg/upgrade.svg"}', "by its folder");
  assert.equal(coreIcons('{"img": "systems/dnd5e/icons/svg/statuses/poisoned.svg"}'), '{"img": "icons/svg/poison.svg"}', "by its name");
  assert.equal(coreIcons('<img src=\\"systems/dnd5e/icons/svg/ink-pot.svg\\">'), '<img src=\\"icons/svg/d20-black.svg\\">', "an unknown one, in a text");
  assert.equal(coreIcons('{"img": "icons/magic/fire/orb.webp", "name": "systems/dnd5e"}'), '{"img": "icons/magic/fire/orb.webp", "name": "systems/dnd5e"}');
});
