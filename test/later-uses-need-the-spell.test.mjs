import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync, readdirSync} from "node:fs";
import {requiresContext} from "../module/helpers/combat.mjs";
import {validateActionDefinition} from "../module/helpers/action-definitions.mjs";
import {evaluatePredicate} from "../module/helpers/predicates.mjs";
import {planStagedActionResolution} from "../module/resolvers/action-pipeline-resolver.mjs";
import {commitConditionEffectMutationPlan} from "../module/resolvers/condition-effect-commit-resolver.mjs";
import {endReplacedEffects, endSustained} from "../module/resolvers/foundry-multiplayer-runtime.mjs";
import {convertItem} from "../scripts/content/dnd5e-to-wildpath.mjs";

const folder = new URL("../packs/_source/srd-items/", import.meta.url);
const packed = readdirSync(folder);
const definitionOf = prefix => JSON.parse(readFileSync(new URL(packed.find(file => file.startsWith(prefix)), folder), "utf8")).system.definition;
const allowed = (definition, actor, game={}) => evaluatePredicate(definition.requires, requiresContext(actor, {game})).ok;

/** Each later use with the status its cast leaves on its caster, and the cast that leaves it. */
const LATER = [
  ["hunter-s-mark-move-mark-", "hunter-s-mark-mark-creature-", "hunters-mark-caster"],
  ["favored-enemy-hunter-s-mark-move-mark-", "favored-enemy-hunter-s-mark-ptz", "hunters-mark-caster"],
  ["hex-curse-new-creature-", "hex-place-curse-", "hex-caster"],
  ["flame-blade-attack-", "flame-blade-evoke-blade-", "flame-blade"],
  ["heat-metal-reheat-", "heat-metal-cast-and-heat-", "heat-metal"],
  ["sunbeam-create-new-sunbeam-", "sunbeam-initial-cast-", "sunbeam"],
  ["eyebite-while-concentrating-", "eyebite-initial-cast-", "eyebite"],
  ["alter-self-attack-claws-", "alter-self-natural-weapons-", "alter-self"],
  ["dispel-evil-and-good-break-enchantment-", "dispel-evil-and-good-cast-", "dispel-evil-and-good"],
  ["dispel-evil-and-good-dismissal-", "dispel-evil-and-good-cast-", "dispel-evil-and-good"],
  ["conjure-woodland-beings-disengage-", "conjure-woodland-beings-cast-", "conjure-woodland-beings"]
];

test("a later use of a concentration spell is refused without its cast and allowed while the spell runs", () => {
  for ( const [later, cast, slug] of LATER ) {
    const [definition, casting] = [definitionOf(later), definitionOf(cast)];
    assert.equal(allowed(definition, {statuses: new Set()}), false, `${later} without the cast`);
    assert.equal(allowed(definition, {statuses: new Set([slug])}), true, `${later} while it runs`);
    const marks = casting.effects.filter(effect => effect.slug === slug);
    assert.deepEqual(marks.map(effect => [effect.concentration, (effect.appliesTo === "source") || (casting.targeting.type === "self")]),
      [[true, true]], `${cast} leaves it on its caster, by its concentration`);
    assert.equal(validateActionDefinition(casting).ok, true, cast);
    assert.equal(validateActionDefinition(definition).ok, true, later);
  }
  assert.ok(!definitionOf("alter-self-aquatic-adaptation-").effects.some(effect => effect.slug), "gills give no claws");
  assert.deepEqual(definitionOf("phantasmal-force-phantasm-damage-").requires, {equals: {path: "ownTurn", value: true}}, "its target's mark gates it already");
});

test("one its text gives a later turn waits for it (Hex, Heat Metal), Move Mark and Flame Blade's attack don't", () => {
  const game = {combat: {id: "c", started: true, round: 2, turn: 0}};
  const caster = slug => ({statuses: new Set([slug]), effects: [{statuses: new Set([slug]), start: {combat: {id: "c"}, round: 2, turn: 0}}]});
  assert.deepEqual([["hex-curse-new-creature-", "hex-caster"], ["heat-metal-reheat-", "heat-metal"], ["hunter-s-mark-move-mark-", "hunters-mark-caster"],
    ["flame-blade-attack-", "flame-blade"]].map(([file, slug]) => allowed(definitionOf(file), caster(slug), game)), [false, false, true, true]);
});

/** A caster, an ogre and a goblin with a commit port, using the packs' Actions. */
function field() {
  const creature = id => ({id, uuid: `Actor.${id}`, documentName: "Actor", effects: [], async deleteEmbeddedDocuments(type, ids) {
    this.effects = this.effects.filter(effect => !ids.includes(effect.id));
  }});
  const actors = Object.fromEntries(["caster", "ogre", "goblin"].map(id => [id, creature(id)]));
  const game = {actors: Object.values(actors), scenes: []};
  let made = 0;
  const persistencePort = {async createEmbeddedDocuments({actor, documents}) {
    const created = documents.map(data => ({...structuredClone(data), id: `effect-${++made}`, uuid: `${actor.uuid}.ActiveEffect.effect-${made}`}));
    actor.effects.push(...created);
    return {ok: true, result: created};
  }};
  let uses = 0;
  const use = async (definition, target) => {
    const state = planStagedActionResolution({id: `resolution:${++uses}`, actorSystem: {resources: {}, pools: []},
      action: {id: definition.id, uuid: "Actor.caster.Item.spell", type: "action", name: definition.label, system: {definition}},
      source: {actorId: "caster"}, targets: target ? [{id: target, actorId: target, tokenId: `token-${target}`, disposition: "enemy"}] : []}).state;
    for ( const plan of state.mutationPlans.filter(entry => entry.type === "conditionEffect") ) {
      const holder = (plan.target?.actorId ?? plan.actorId ?? plan.targetRef?.actorId) ?? target;
      const own = definition.effects.find(effect => effect.slug === plan.conditionId)?.appliesTo === "source";
      assert.equal((await commitConditionEffectMutationPlan(actors[own ? "caster" : holder], plan, {persistencePort})).ok, true);
    }
    await endReplacedEffects({options: {actor: actors.caster}, state}, {game});
  };
  const held = () => Object.fromEntries(Object.values(actors).map(actor => [actor.id, actor.effects.flatMap(effect => [...effect.statuses])]));
  return {actors, game, use, held};
}
/** A definition as cast with its slot answered, wherever its creatures stand. */
const bare = ({configuration: _configuration, requires: _requires, range: _range, ...definition}) => ({...definition, costs: {allOf: []},
  targeting: {type: definition.targeting.type, required: definition.targeting.required, count: definition.targeting.count}});

test("moving a mark clears the living first target and keeps the caster's own; the spell's end clears both", async () => {
  for ( const [first, move, mark] of [["hunter-s-mark-mark-creature-", "hunter-s-mark-move-mark-", "hunters-mark"],
    ["favored-enemy-hunter-s-mark-ptz", "favored-enemy-hunter-s-mark-move-mark-", "hunters-mark"], ["hex-place-curse-", "hex-curse-new-creature-", "hex"]] ) {
    const {actors, game, use, held} = field();
    // Hex keeps one chosen ability's effect (its effect-choice) and its caster's marker.
    const chosen = definition => ({...definition, effects: definition.effects.filter((effect, index) => !index || (effect.slug !== mark))});
    await use(chosen(bare(definitionOf(first))), "ogre");
    assert.deepEqual(held(), {caster: [`${mark}-caster`], ogre: [mark], goblin: []}, first);
    await use(chosen(bare(definitionOf(move))), "goblin");
    assert.deepEqual(held(), {caster: [`${mark}-caster`], ogre: [], goblin: [mark]}, move);
    await endSustained(actors.caster, game);
    assert.deepEqual(held(), {caster: [], ogre: [], goblin: []}, "its concentration over");
  }
});

test("an area spell leaves its marker with nobody in the area (Conjure Woodland Beings, Sunbeam, Call Lightning)", async () => {
  for ( const [file, slug] of [["conjure-woodland-beings-cast-", "conjure-woodland-beings"], ["sunbeam-initial-cast-", "sunbeam"],
    ["call-lightning-phbspl", "call-lightning"]] ) {
    const {use, held} = field();
    await use(bare(definitionOf(file)));
    assert.deepEqual(held(), {caster: [slug], ogre: [], goblin: []}, file);
  }
});

test("several casts whose text names no later use each leave the marker; a spell with no concentration is left alone", () => {
  const spell = (properties, names=["Fire Form", "Ice Form"]) => convertItem({_id: "testForms0000001", name: "Forms", type: "spell", img: "", effects: [],
    system: {source: {rules: "2024", license: "CC-BY-4.0", book: "SRD 5.2", revision: 1}, identifier: "forms", level: 1, properties, activation: {type: "action"},
      duration: {value: "1", units: "minute"}, range: {units: "self"}, target: {affects: {type: "self"}, template: {}}, description: {value: "<p>You take a form.</p>"},
      activities: Object.fromEntries([...names, "Lash"].map((name, sort) => [`act${sort}`, {_id: `act${sort}`, type: "utility", name, sort,
        activation: {type: "action"}, consumption: {spellSlot: name !== "Lash", targets: []}, effects: []}]))}});
  const of = ({items}) => items.map(({system: {definition}}) => [(definition.effects ?? []).map(effect => effect.slug), definition.requires ?? null]);
  assert.deepEqual(of(spell(["vocal", "concentration"])), [[["forms"], null], [["forms"], null], [[], {hasCondition: "forms"}]]);
  assert.deepEqual(of(spell(["vocal"])).at(-1), [[], null]);
});
