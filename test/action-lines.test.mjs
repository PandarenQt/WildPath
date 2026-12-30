import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {actionLines, promptActionConfiguration, renderConfigurationPreview} from "../module/adapters/foundry-v14-prompt-adapter.mjs";
import {commonAction} from "../module/helpers/common-actions.mjs";
import {scrollDefinition} from "../module/helpers/spell-scrolls.mjs";
import {WILDPATH} from "../module/config.mjs";

const json = path => JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8"));
const lang = json("../lang/en.json");
const find = key => key.split(".").reduce((node, part) => node?.[part], lang);
globalThis.game = {i18n: {lang: "en", has: key => typeof find(key) === "string", localize: key => find(key) ?? key,
  format: (key, data={}) => (find(key) ?? key).replace(/\{(\w+)\}/gu, (_, name) => data[name] ?? "")}};
globalThis.CONFIG = {WILDPATH};

const spell = file => json(`../packs/_source/srd-items/${file}.json`).system.definition;
const slot = level => ({resources: {action: {value: 1, max: 1}}, pools: [{id: `spell-slot.${level}`, label: `Level ${level} slot`, value: 1, max: 1}]});
const linesOf = (definition, actorSystem, numbers) => Object.fromEntries(actionLines({definition, actorSystem, numbers}));
/** A user's numbers as actionNumbers gives them: `rolled` is what the resolver takes for the same ones. */
const own = ({damage=0, healing=0, baseExpression=null, extra=[], ...rest}) => ({damage, healing, baseExpression, extra, ...rest, rolled: {
  damage: {modifierTotal: damage, ...(baseExpression ? {baseExpression} : {}), extraComponents: extra.map(({less, ...entry}, index) => (
    {id: `extra:${index}`, damageType: "slashing", ...entry, metadata: less ? {subtract: true, minimum: 1} : {}}))}, healing: {modifierTotal: healing}}});

test("the user's own numbers join: to hit, the damage modifier on the first roll, a larger die, and a spell's DC", () => {
  const sword = spell("longsword-phbwepLongsword0");
  const two = {...sword, damage: [...sword.damage, {id: "fire", expression: {type: "dice", number: 1, faces: 4}, damageType: "fire"}]};
  const lines = linesOf(two, slot(1), own({hit: 5, damage: 3}));
  assert.deepEqual([lines["To hit"], lines.Damage], ["+5", "4~11 Slashing + 1~4 Fire (1d8 + 3 Slashing + 1d4 Fire)"]);
  assert.equal(linesOf(sword, slot(1), own({hit: -1, damage: -1, baseExpression: {type: "dice", number: 1, faces: 10}})).Damage, "0~9 Slashing (1d10 − 1)");
  assert.equal(linesOf(spell("fireball-phbsplFireball00"), slot(3), {dc: 15}).Save, "Agility DC 15");
});

test("dice its user's rules add to every hit join the damage, and those they take show as less", () => {
  const die = (faces, more) => ({expression: {type: "dice", number: 1, faces}, ...more});
  assert.equal(linesOf(spell("longsword-phbwepLongsword0"), slot(1), own({hit: 5, damage: 4, extra: [die(8, {damageType: "radiant"}), die(6, {less: true})]})).Damage,
    "0~11 Slashing + 1~8 Radiant (1d8 + 4 Slashing + 1d8 Radiant − 1d6)");
});

test("damage equal to what is left in a pool names the pool", () => {
  const wings = {schemaVersion: 1, id: "action:wings", costs: {allOf: []}, targeting: {type: "single", count: 1},
    damage: [{id: "damage-1", damageType: "force", expression: {type: "resource-current", resource: "wings-damage"}}]};
  assert.equal(linesOf(wings, {pools: [{id: "wings-damage", label: "Recorded damage", value: 8, max: 999}]}).Damage, "8 Force (Recorded damage left)");
});

test("a spell's numbers are read at the level it is cast at, and a written DC gives way to its user's", () => {
  const levels = [];
  const numbers = level => { levels.push(level); return own({healing: level + 2}); };
  assert.equal(linesOf(spell("cure-wounds-phbsplCureWounds"), {...slot(2), abilities: {presence: {value: 16}}, spellcasting: {ability: "presence"}}, numbers).Healing,
    "11~39 (2d8 + 3 + 2d8 + 4)");
  assert.deepEqual(levels, [2]);
  linesOf(spell("staff-of-healing-cure-wounds-39dl98cmojfi0000"), {...slot(2), pools: [...slot(2).pools, {id: "staff-of-healing", value: 4, max: 10}]}, numbers);
  assert.deepEqual(levels, [2, null], "a staff's charges spend no slot");
  assert.equal(linesOf(scrollDefinition(spell("fireball-phbsplFireball00")), slot(1), {dc: 17}).Save, "Agility DC 17");
});

test("a higher slot that needs no Concentration says so in the choices", () => {
  const file = "bestow-curse-curse-ability-phbsplBestowCurs";
  const preview = level => renderConfigurationPreview({definition: spell(file), actorSystem: slot(level), concentration: "Bless",
    choices: {"effect-choice": {optionId: "effect-option-1"}, "spell-slot": {resourceId: `spell-slot.${level}`}}});
  assert.match(preview(3), /Concentration, up to/u);
  assert.match(preview(3), /Bless/u);
  assert.doesNotMatch(preview(5), /Concentration|Bless/u);
});

test("an Action's lines say its range, area, save and dice, with its lowest slot chosen", () => {
  const fireball = linesOf(spell("fireball-phbsplFireball00"), slot(3));
  assert.deepEqual([fireball.Range, fireball.Area, fireball.Damage], ["150 ft.", "20 ft. radius", "8~48 Fire (8d6)"]);
  assert.match(fireball.Spends, /Level 3 spell slot/u);
  const falseLife = linesOf(spell("false-life-phbsplFalseLife0"), slot(1));
  assert.deepEqual([Object.hasOwn(falseLife, "Temporary Hit Points"), falseLife.Healing], [true, undefined], "Temporary Hit Points are no healing");
  const broke = linesOf(spell("fireball-phbsplFireball00"), {resources: {action: {value: 0, max: 1}}, pools: []});
  assert.deepEqual([broke.Range, broke.Damage, broke.Spends], ["150 ft.", "8~48 Fire (8d6)", undefined], "with no slot left it still says what it does");
});

test("a choice with options is read at its first one, and an attack says both its ranges", () => {
  const bow = {schemaVersion: 1, id: "action:bow", costs: {allOf: [{capability: "action", amount: 1}]}, targeting: {type: "single", count: 1},
    range: {type: "ranged", normal: {value: 150, unit: "ft"}, long: {value: 600, unit: "ft"}},
    damage: [{id: "damage-1", damageType: "acid", expression: {type: "dice", number: 1, faces: 8}}],
    configuration: [{id: "type", type: "damage-type", label: "Type", required: true, allowedDamageTypes: ["fire", "cold"],
      effects: [{type: "replaceDamageType", componentIds: ["damage-1"], damageTypeChoiceId: "type"}]}]};
  const lines = linesOf(bow, slot(1));
  assert.deepEqual([lines.Range, lines.Damage], ["150/600 ft.", "1~8 Fire (1d8)"]);
});

test("a spell says its healing, how long it lasts, and what it concentrates on", () => {
  const cure = presence => linesOf(spell("cure-wounds-phbsplCureWounds"), {...slot(1), abilities: {presence: {value: presence}},
    spellcasting: {ability: "presence"}}).Healing;
  assert.deepEqual([cure(18), cure(8)], ["6~20 (2d8 + 4)", "1~15 (2d8 − 1)"], "the caster's own modifier, not its shorthand");
  assert.equal(linesOf(spell("bless-phbsplBless00000"), slot(1)).Duration, "Concentration, up to 1 minute");
});

test("a costly Material component is shown, in the choices too; a follow-up, a scroll and a magic item's cast need none", () => {
  const revivify = spell("revivify-phbsplRevivify00");
  assert.equal(linesOf(revivify, slot(3)).Materials, "a diamond worth 300+ GP, which the spell consumes");
  assert.match(renderConfigurationPreview({definition: revivify, actorSystem: slot(3), choices: {"spell-slot": {resourceId: "spell-slot.3"}}}),
    /<dt>Materials<\/dt><dd>a diamond worth 300\+ GP/u);
  assert.equal(scrollDefinition(revivify).metadata.materials, undefined);
  for ( const file of ["crystal-ball-scrying-11x9k74lkt6k0000", "heroes-feast-consume-feast-17dt0mevl6cby000"] ) {
    assert.equal(spell(file).metadata?.materials, undefined, file);
  }
});

test("movement spent reads in feet, not as a number of movements", () => {
  const mount = commonAction({uuid: "Actor.hero", system: {walkingSpeed: 30}}, "mount", {mountable: true, ownsTarget: true}).system.definition;
  assert.equal(linesOf(mount, {resources: {movement: {value: 30, max: 30}}}).Spends, "15 ft of movement");
});

test("a choice whose option is too long for a field beside its label puts the label above it", async () => {
  const content = async id => {
    let shown;
    const action = commonAction({uuid: "Actor.hero", system: {walkingSpeed: 30}}, id, {mountable: true, ownsTarget: true});
    await promptActionConfiguration({definition: action.system.definition, actorSystem: {resources: {action: {value: 1, max: 1}, movement: {value: 30, max: 30}}},
      DialogV2: {input: async options => { shown = options.content; return null; }}});
    return shown;
  };
  assert.match(await content("mount"), /class="form-group stacked"/u);
  assert.match(await content("improvised"), /class="form-group"/u);
});
