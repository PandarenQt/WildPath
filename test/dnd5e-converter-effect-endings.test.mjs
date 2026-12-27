import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {convertItem} from "../scripts/content/dnd5e-to-wildpath.mjs";
import {normalizeActionDefinition, validateActionDefinition} from "../module/helpers/action-definitions.mjs";
import {planStagedActionResolution, resumeStagedActionResolution} from "../module/resolvers/action-pipeline-resolver.mjs";

// Wave E C8 (effect-end-conditions phase 5): how an effect ends early, read from wording into its `endsWhen` list.
// Synthetic documents in dnd5e 6.x's shape (mechanics only); the wording is the SRD's.
const SRD = {license: "CC-BY-4.0", rules: "2024", book: ""};
const id = name => `test${name.replace(/\W/g, "")}`.padEnd(16, "0").slice(0, 16);
const activity = (_id, type, data={}) => ({_id, type, sort: 0, activation: {type: "action", override: false, condition: ""},
  range: {units: "touch", override: false}, target: {override: false, prompt: true, template: {}, affects: {type: "creature", count: "1"}},
  effects: [], consumption: {targets: []}, duration: {units: "inst", override: false}, ...data});
const effect = (_id, name, statuses=[], description="") => ({_id, name, statuses, description, changes: [], transfer: false,
  duration: {seconds: 3600}});
const item = (type, name, text, activities, effects=[], system={}) => convertItem({_id: id(name), name, type, img: "icons/svg/item-bag.svg",
  effects, system: {source: SRD, identifier: name.toLowerCase().replace(/\W+/g, "-"), description: {value: text}, activities,
    ...(type === "spell" ? {level: 2, school: "ill", properties: ["vocal", "concentration"], preparation: {mode: "prepared"},
      activation: {type: "action"}, duration: {value: "1", units: "hour"}, range: {units: "touch"}} : {type: {value: "monster"}}), ...system}},
{creature: {name: "Monster", itemNames: {}, modifier: () => 3, proficiency: 3, challenge: 5, passive: () => 10}});
const valid = definition => assert.deepEqual(validateActionDefinition(definition).errors, [], definition.label);
const ACTING = ["attacks", "damages", {when: "acts", actions: {tagsAny: ["cast"]}}];

const invisible = (text, description="") => item("spell", "Invisibility", `<p>${text}</p>`,
  {a: activity("actcast000000000", "utility", {effects: [{_id: "effinvisible0000"}]})},
  [effect("effinvisible0000", "Invisible", ["invisible"], description)]).items[0].system.definition;

test("an effect ends once its creature attacks, deals damage or casts a spell, read from its text or its effect's words", () => {
  const spell = invisible("A creature you touch has the Invisible condition until the spell ends. The spell ends early immediately after"
    + " the target makes an attack roll, deals damage, or casts a spell.");
  assert.deepEqual(spell.effects[0].metadata.endsWhen, ACTING);
  valid(spell);
  // A Potion of Invisibility's second person.
  assert.deepEqual(invisible("The effect ends early if you make an attack roll, deal damage, or cast a spell.").effects[0].metadata.endsWhen, ACTING);
  // One with Shadows says it in its effect's own words alone.
  assert.deepEqual(invisible("You can cast Invisibility on yourself without expending a spell slot.",
    "<p>The spell ends early immediately after the target makes an attack roll, deals damage, or casts a spell.</p>").effects[0].metadata.endsWhen,
  ACTING);
  // Greater Invisibility's never ends early.
  assert.equal(invisible("A creature you touch has the Invisible condition until the spell ends.").effects[0].metadata, undefined);
});

test("Sanctuary's Warded ends once its creature attacks, casts a spell or deals damage", () => {
  const definition = item("spell", "Sanctuary", "<p>You ward a creature within range.</p>",
    {a: activity("actcast000000000", "utility", {effects: [{_id: "effwarded000000"}]})},
    [effect("effwarded000000", "Warded")]).items[0].system.definition;
  assert.deepEqual(definition.effects[0].endsWhen, ACTING);
  valid(definition);
});

const dominate = text => item("feat", "Dominate Mind", `<p>Wisdom Saving Throw: DC 16, one creature the aboleth can see within 30 feet.`
  + ` Failure: The target has the Charmed condition ${text}</p>`, {a: activity("actsave000000000", "save",
  {range: {units: "ft", value: "30"}, save: {ability: ["wis"], dc: {calculation: "", formula: "16"}}, damage: {parts: []}})})
  .items[0].system.definition;

test("a condition lasting until its giver dies or is on another plane ends with either (an Aboleth's Dominate Mind)", () => {
  const charm = dominate("until the aboleth dies or is on a different plane of existence from the target.");
  assert.deepEqual([charm.effects[0].conditionId, charm.effects[0].metadata.endsWhen], ["charmed", ["sourceDies", "sourceAway"]]);
  valid(charm);
  assert.equal(dominate("for 1 hour.").effects[0].metadata?.endsWhen, undefined);
});

const wound = closes => item("feat", "Infernal Glaive", "<p>Constitution Saving Throw: DC 12. Failure: The target receives an infernal"
  + " wound. While wounded, the target loses 5 (1d10) Hit Points at the start of each of its turns. The wound closes after 1 minute"
  + `${closes}.</p>`, {a: activity("actsave000000000", "save", {range: {units: "ft", value: "10"}, save: {ability: ["con"],
  dc: {calculation: "", formula: "12"}}, damage: {parts: []}, duration: {units: "minute", value: "1"}}),
  b: activity("actwound00000000", "damage", {name: "Damage: Infernal Wound", activation: {type: "", override: false},
    damage: {parts: [{number: 1, denomination: 10, types: []}]}})});

test("a wound a spell's healing closes ends on that healing, and with its stanch read nothing of it is by hand (a Bearded Devil's)", () => {
  const glaive = wound(", after a spell restores Hit Points to the target, or after the target or a creature within 5 feet of it takes an"
    + " action to stanch the wound, doing so by succeeding on a DC 12 Wisdom (Medicine) check");
  const [marker] = glaive.items[0].system.definition.effects;
  assert.deepEqual(marker.metadata.endsWhen, [{when: "healed", actions: {tagsAny: ["spell"]}}]);
  assert.deepEqual([marker.metadata.escapeDC, marker.metadata.escapeSkills], [12, ["medicine"]], "the stanch is its escape");
  assert.equal(glaive.notes.some(note => note.includes("ends its wound early")), false);
  valid(glaive.items[0].system.definition);
  // Without the healing it stays noted.
  const stanched = wound(", or after the target or a creature within 5 feet of it takes an action to stanch the wound, doing so by"
    + " succeeding on a DC 12 Wisdom (Medicine) check");
  assert.equal(stanched.items[0].system.definition.effects[0].metadata.endsWhen, undefined);
  assert.ok(stanched.notes.includes("save: what ends its wound early (its text) is by hand"));
  // A stanch no escape reads keeps it noted beside the healing.
  const unread = wound(", after a spell restores Hit Points to the target, or after a creature takes an action to bandage it");
  assert.deepEqual(unread.items[0].system.definition.effects[0].metadata.endsWhen, [{when: "healed", actions: {tagsAny: ["spell"]}}]);
  assert.ok(unread.notes.includes("save: what ends its wound early (its text) is by hand"));
});

test("the SRD documents carry their endings, as reconverted", () => {
  const read = (pack, name) => JSON.parse(readFileSync(`packs/_source/${pack}/${name}.json`, "utf8"));
  const own = (pack, name, item=null) => {
    const document = read(pack, name);
    const definition = item ? document.items.find(entry => entry.name === item).system.definition : document.system.definition;
    valid(definition);
    return definition.effects[0];
  };
  for ( const name of ["invisibility-phbsplInvisibili", "one-with-shadows-phbinvOnewithSha", "potion-of-invisibility-dmgPotionOfInvis",
    "dust-of-disappearance-dmgDustOfDisappe"] ) assert.deepEqual(own("srd-items", name).metadata.endsWhen, ACTING, name);
  assert.deepEqual(own("srd-creatures", "mage-mmMage0000000000", "Invisibility").metadata.endsWhen, ACTING);
  assert.equal(own("srd-items", "greater-invisibility-phbsplGreaterInv").metadata, undefined);
  assert.deepEqual(own("srd-items", "sanctuary-cast-phbSanctuary0000").endsWhen, ACTING);
  assert.deepEqual(own("srd-creatures", "priest-acolyte-mmPriestAcolyte0", "Sanctuary").endsWhen, ACTING);
  assert.deepEqual(own("srd-creatures", "aboleth-mmAboleth0000000", "Dominate Mind").metadata.endsWhen, ["sourceDies", "sourceAway"]);
  for ( const [name, attack] of [["bearded-devil-mmBeardedDevil00", "Infernal Glaive (save)"], ["horned-devil-mmHornedDevil000",
    "Infernal Tail (Save)"]] ) assert.deepEqual(own("srd-creatures", name, attack).metadata.endsWhen, [{when: "healed", actions: {tagsAny: ["spell"]}}]);
});

// dnd5e's "until the start of your next turn" (the Shield spell's): an expiry with no value beside it.
const until = (expiry, value=null) => item("spell", "Test Barrier", "<p>A barrier protects you.</p>",
  {a: activity("actcast000000000", "utility", {effects: [{_id: "effbarrier000000"}]})},
  [{_id: "effbarrier000000", name: "Barrier", statuses: ["poisoned"], description: "", changes: [], transfer: false,
    duration: {value, units: "seconds", expiry}}]).items[0].system.definition.effects[0].duration;

test("an effect dnd5e times by a turn alone lasts until that turn, its caster's or its creature's", () => {
  assert.deepEqual(["sourceStart", "sourceEnd", "targetStart", "targetEnd"].map(expiry => until(expiry)),
    ["sourceTurnStart", "sourceTurnEnd", "targetTurnStart", "targetTurnEnd"].map(expiry => ({value: 1, units: "rounds", expiry})));
  assert.equal(until(null), undefined, "no time at all is none");
  assert.equal(until("turnStart"), undefined, "a turn that is no one's is none");
});

test("the committed SRD: Shield and the rays end on their turn, and Power Word Stun's Stunned waits for its save", () => {
  const named = (name, find) => JSON.parse(readFileSync(new URL(`../packs/_source/srd-items/${name}.json`, import.meta.url), "utf8"))
    .system.definition.effects.find(find ?? (() => true));
  for ( const [name, expiry] of [["shield-phbsplShield0000", "sourceTurnStart"], ["ray-of-frost-phbsplRayofFrost", "sourceTurnStart"],
    ["ray-of-sickness-phbsplRayofSickn", "sourceTurnEnd"], ["blink-phbsplBlink00000", "sourceTurnStart"]] ) {
    assert.deepEqual(named(name).duration, {value: 1, units: "rounds", expiry}, name);
  }
  assert.equal(named("power-word-stun-phbsplPowerWordS", effect => effect.conditionId === "stunned").duration, undefined);
});

test("an effect that starts on a die rolled each turn (Blink's) says so by hand", () => {
  const cast = text => item("spell", "Test Flicker", `<p>${text}</p>`, {a: activity("actcast000000000", "utility",
    {effects: [{_id: "effinvisible0000"}]})}, [effect("effinvisible0000", "Gone", ["invisible"])]).notes.filter(note => note.startsWith("roll:"));
  assert.deepEqual(cast("[[/r 1d6]]{Roll 1d6} at the end of each of your turns for the duration."),
    ["roll: \"Roll 1d6 at the end of each of your turns\" is by hand; its effect starts when it is used"]);
  assert.deepEqual(cast("You flicker for the duration."), []);
});

test("the committed SRD: the save decides Ray of Enfeeblement's and Irresistible Dance's effect, not their caster", () => {
  for ( const [name, success, failure] of [["ray-of-enfeeblement-phbsplRayofEnfee", "Brief Enfeeblement", ["Enervated"]],
    ["staff-of-power-ray-of-enfeeblement-5qac8fa9bj4r0000", "Brief Enfeeblement", ["Enervated"]],
    ["irresistible-dance-phbsplOttosIrres", "Short Dance", ["charmed", "Irresistible Dance"]]] ) {
    const {definition} = JSON.parse(readFileSync(new URL(`../packs/_source/srd-items/${name}.json`, import.meta.url), "utf8")).system;
    assert.equal((definition.configuration ?? []).some(choice => choice.id === "effect-choice"), false, `${name}: nothing to choose`);
    const brief = definition.effects.find(effect => effect.name === success);
    assert.deepEqual([brief.saveOutcomePolicy, brief.concentration, brief.repeatSave], ["success", undefined, undefined], name);
    const landed = natural => {
      const {state} = planStagedActionResolution({id: `resolution:${name}:${natural}`, source: {actorId: "actor-caster"},
        actorSystem: {resources: {action: {value: 1, max: 1}}, pools: []},
        action: {id: definition.id, name: definition.label, definition: normalizeActionDefinition({...definition,
          configuration: [], range: undefined, costs: {allOf: []},
          save: {...definition.save, dc: {value: 13}}})},
        targets: [{id: "ogre", actorId: "actor-ogre", name: "Ogre", disposition: "hostile"}]});
      const [request] = state.pendingRequests;
      const done = resumeStagedActionResolution({state, response: {resolutionId: state.id, requestId: request.id, type: request.type,
        value: {requestId: request.payload.rollRequest.id, resolutionId: state.id, type: request.payload.rollRequest.type, natural, total: natural}}});
      assert.equal(done.ok, true, JSON.stringify(done.state.errors));
      return done.state.mutationPlans.filter(plan => plan.type === "conditionEffect")
        .map(plan => definition.effects.find(effect => plan.conditionId === `${definition.id}:${effect.id}`)?.name ?? plan.conditionId);
    };
    assert.deepEqual([landed(20), landed(2)], [[success], failure], name);
  }
});
