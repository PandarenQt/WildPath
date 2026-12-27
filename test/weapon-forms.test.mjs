import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync, readdirSync} from "node:fs";
import {attackTags, weaponForms} from "../module/helpers/combat-statistics.mjs";
import {actionDefinitionFromItem} from "../module/helpers/action-definitions.mjs";
import {createFoundryEnchantments} from "../module/adapters/foundry-v14-enchantments.mjs";
import {hostedRules} from "../module/helpers/effect-sources.mjs";
import {evaluatePredicate} from "../module/helpers/predicates.mjs";
import {attackEventTags} from "../module/resolvers/action-pipeline-resolver.mjs";

// The SRD's own weapons: each attack a top-level Action, those of one weapon sharing their converted source id.
const packs = new URL("../packs/_source/srd-items/", import.meta.url);
const files = readdirSync(packs);
const packed = prefix => JSON.parse(readFileSync(new URL(files.find(file => file.startsWith(prefix)), packs)));
const weapon = (file, id, over={}) => ({...packed(file), id, effects: [], ...over});
const longsword = (n, over) => [weapon("longsword-phb", `sword${n}`, over), weapon("longsword-two-handed-", `both${n}`)];
const ids = list => list.map(item => item.id);
const actorOf = (items, effects=[]) => ({id: "hero", uuid: "Actor.hero", effects, system: {details: {level: 5}}, items: Object.assign(items, {get: id => items.find(item => item.id === id)})});
const tagsOf = (actor, item) => attackTags(actor, item.system.definition, {item}).tags;

test("a weapon's forms are the Actions of its own copy: the second Longsword's go with the second, whatever they are named", () => {
  const [one, oneBoth] = longsword(1, {name: "Dawnbringer"});
  const [two, twoBoth] = longsword(2);
  const items = [one, oneBoth, two, twoBoth, weapon("shortsword-", "short")];
  assert.deepEqual(items.map(item => ids(weaponForms(item, items))), [["sword1", "both1"], ["both1", "sword1"], ["sword2", "both2"], ["both2", "sword2"], ["short"]]);
  const spear = [weapon("spear-phb", "stab"), weapon("spear-thrown-", "throw"), weapon("spear-two-handed-", "brace")];
  assert.deepEqual(ids(weaponForms(spear[1], spear)), ["throw", "stab", "brace"], "a Spear's three");
  const granted = {...oneBoth, flags: {wildpath: {...oneBoth.flags.wildpath, grantedBy: "gear"}}};
  assert.deepEqual(ids(weaponForms(granted, [one, granted])), ["both1"], "one gear grants: the gear is the weapon");
});

test("a sword from before two-handed attacks does not take a newer sword's, and a bonus on the newer one reaches both its attacks", () => {
  const [old] = longsword(0);
  const [fresh, freshBoth] = longsword(1);
  const forms = items => Object.fromEntries(items.map(item => [item.id, ids(weaponForms(item, items))]));
  const expected = {sword0: ["sword0"], sword1: ["sword1", "both1"], both1: ["both1", "sword1"]};
  assert.deepEqual(forms([old, fresh, freshBoth]), expected);
  assert.deepEqual(forms([fresh, freshBoth, old]), expected);
  assert.deepEqual(forms([...longsword(1), ...longsword(2)].sort((a, b) => a.name.localeCompare(b.name))),
    {sword1: ["sword1", "both1"], both1: ["both1", "sword1"], sword2: ["sword2", "both2"], both2: ["both2", "sword2"]}, "complete ones pair by place in any order");
  const actor = actorOf([old, fresh, freshBoth]);
  assert.ok(tagsOf(actor, freshBoth).includes("weapon:sword1"));
  assert.ok(!tagsOf(actor, freshBoth).includes("weapon:sword0"));
});

test("Weapon +1 on a Longsword reaches both its attacks and neither of a second one's; put on again it replaces the first", async () => {
  const [one, oneBoth] = longsword(1);
  const [two, twoBoth] = longsword(2);
  const actor = actorOf([one, oneBoth, two, twoBoth]);
  for ( const item of actor.items ) {
    item.createEmbeddedDocuments = async (_type, data) => { const made = data.map(effect => ({...effect, id: "bound", parent: {documentName: "Item", id: item.id}})); item.effects.push(...made); return made; };
    item.deleteEmbeddedDocuments = async (_type, gone) => { item.effects = item.effects.filter(effect => !gone.includes(effect.id)); };
  }
  const template = packed("weapon-1-2-or-3-");
  const enchant = value => createFoundryEnchantments({game: {user: {id: "gm"}, users: {activeGM: {id: "gm"}}, actors: [], scenes: []}})
    .afterResolution({options: {actor}, state: {actionDefinition: template.system.definition,
      configuration: {choices: [{id: "item", value}, {id: "enchantment", value: "0"}]}}});
  await enchant("both1");
  await enchant("sword1");
  assert.deepEqual(actor.items.map(item => item.effects.length), [1, 0, 0, 0], "one binding for the weapon");
  const [attackRule] = hostedRules(one.effects[0]);
  assert.deepEqual(actor.items.map(item => evaluatePredicate(attackRule.predicate, {tags: tagsOf(actor, item)}).ok), [true, true, false, false]);
  assert.deepEqual(actor.items.map(item => tagsOf(actor, item).includes("enchanted:weapon-1-2-or-3")), [true, true, false, false]);
  // A rider on its hit answers the other form's too.
  const {weaponId, weaponFormIds, enchantments} = attackTags(actor, oneBoth.system.definition, {item: oneBoth});
  const tags = attackEventTags({results: {}}, {attack: {weaponId, weaponFormIds, enchantments}});
  assert.ok(["weapon:both1", "weapon:sword1", "enchanted:weapon-1-2-or-3"].every(tag => tags.includes(tag)), tags.join());
});

test("a choice of weapon lists a weapon once, by the first of its attacks that fits, and none whose other form is magical", () => {
  const [one, oneBoth] = longsword(1);
  const [two, twoBoth] = longsword(2);
  const dagger = [weapon("dagger-phb", "stab"), weapon("dagger-thrown-", "throw")];
  const optionsOf = (optionsFrom, effects) => actionDefinitionFromItem({type: "action", id: "spell",
    actor: actorOf([one, oneBoth, two, twoBoth, ...dagger], effects), system: {definition: {schemaVersion: 1, id: "action:choose", label: "Choose", costs: {allOf: []}, targeting: {type: "self"},
      configuration: [{id: "weapon", type: "select-one", label: "Weapon", required: true, options: [], optionsFrom}]}}})
    .definition.configuration[0].options.map(option => option.value);
  assert.deepEqual(optionsOf({type: "weapons"}), ["sword1", "sword2", "stab"]);
  assert.deepEqual(optionsOf({type: "gear", kinds: ["weapon"]}), ["sword1", "sword2", "stab"]);
  assert.deepEqual(optionsOf({type: "weapons", thrown: true}), ["throw"], "only its thrown attack fits");
  assert.deepEqual(optionsOf({type: "weapons", each: "attack"}), ["sword1", "both1", "sword2", "both2", "stab", "throw"], "each attack");
  // Magic Weapon was cast on the two-handed form when both were offered.
  const cast = {disabled: false, flags: {wildpath: {conditionEffect: {definition: {magicWeapon: "both1"}}}}};
  assert.deepEqual(optionsOf({type: "weapons", magical: false}, [cast]), ["sword2", "stab"]);
});
