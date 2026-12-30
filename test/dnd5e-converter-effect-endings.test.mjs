import {test} from "node:test";
import assert from "node:assert/strict";
import {abilityTestRules, activityText, behaviorRows, convertItem, endsWhenIncapacitated, noOpportunityWhile, oneThingWhile, turnEndRoll} from "../scripts/content/dnd5e-to-wildpath.mjs";
import {assertReads, SRD, id, valid} from "./fixtures/converter-reads.mjs";
import {forbiddingRule, resourceCapsFromRuleElements, rollModesFromRuleElements} from "../module/helpers/rule-elements.mjs";
import {normalizeActionDefinition, validateActionDefinition, validateCarriedArea} from "../module/helpers/action-definitions.mjs";
import {resolveActionConfiguration} from "../module/helpers/action-configuration.mjs";
import {effectGrantedItems} from "../module/helpers/effect-sources.mjs";
import {createFoundryAutomationDispatcher} from "../module/adapters/foundry-v14-automation-dispatcher.mjs";
import {RESOLUTION_REQUEST_TYPES} from "../module/helpers/resolution-state.mjs";
import {endEffectsOnStatusChange, endEffectsOnTargets, endEffectsWhenDamaged} from "../module/resolvers/foundry-multiplayer-runtime.mjs";
import {planStagedActionResolution, resumeStagedActionResolution} from "../module/resolvers/action-pipeline-resolver.mjs";
import {packed, srdItem} from "./fixtures/packed.mjs";
import {commonAction} from "../module/helpers/common-actions.mjs";

// Wave E C8 (effect-end-conditions phase 5): how an effect ends early, read from wording into its `endsWhen` list.
// Synthetic documents in dnd5e 6.x's shape (mechanics only); the wording is the SRD's.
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
  const own = (pack, name, item=null) => {
    const document = packed(pack, name);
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
  const named = (name, find) => srdItem(name)
    .system.definition.effects.find(find ?? (() => true));
  for ( const [name, expiry] of [["shield-phbsplShield0000", "sourceTurnStart"], ["ray-of-frost-phbsplRayofFrost", "sourceTurnStart"],
    ["ray-of-sickness-phbsplRayofSickn", "sourceTurnEnd"]] ) {
    assert.deepEqual(named(name).duration, {value: 1, units: "rounds", expiry}, name);
  }
  assert.equal(named("power-word-stun-phbsplPowerWordS", effect => effect.conditionId === "stunned").duration, undefined);
});

test("an effect that starts on a die rolled each turn (Blink's), its results unread, says so by hand", () => {
  const cast = text => item("spell", "Test Flicker", `<p>${text}</p>`, {a: activity("actcast000000000", "utility",
    {effects: [{_id: "effinvisible0000"}]})}, [effect("effinvisible0000", "Gone", ["invisible"])]).notes.filter(note => note.startsWith("roll:"));
  assert.deepEqual(cast("[[/r 1d6]]{Roll 1d6} at the end of each of your turns for the duration."),
    ["roll: \"Roll 1d6 at the end of each of your turns\" is by hand; its effect starts when it is used"]);
  assert.deepEqual(cast("You flicker for the duration."), []);
});

test("the committed SRD: the save decides Ray of Enfeeblement's and Irresistible Dance's effect, not their caster", () => {
  for ( const [name, success, failure] of [["ray-of-enfeeblement-phbsplRayofEnfee", "Brief Enfeeblement", ["Enervated"]],
    ["staff-of-power-ray-of-enfeeblement-5qac8fa9bj4r0000", "Brief Enfeeblement", ["Enervated"]],
    ["irresistible-dance-phbsplOttosIrres", "Short Dance", ["charmed", "irresistible-dance"]]] ) {
    const {definition} = srdItem(name).system;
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

const saved = {save: {ability: ["wis"], dc: {calculation: "", formula: "15"}}, damage: {onSave: "none", parts: []}};
const sleep = () => item("spell", "Slumber", "<p>Each creature of your choice must succeed on a Wisdom saving throw or have the Incapacitated condition until"
  + " the end of its next turn, at which point it must repeat the save. If the target fails the second save, the target has the Unconscious condition"
  + " for the duration. The spell ends on a target if it takes damage or someone within 5 feet of it takes an action to shake it out of the spell's"
  + " effect.</p>", {a: activity("actcast000000000", "save", {effects: [{_id: "effslumber000000"}], ...saved})},
[effect("effslumber000000", "Drowsy", ["incapacitated"])]).items[0].system.definition;

/** The statuses left on a creature under these effect rows once the one giving `gone` ends, with `remaining` of its time left. */
async function run(rows, gone, remaining=30) {
  const held = rows.map((row, index) => ({id: String(index), statuses: new Set([row.slug ?? row.conditionId]),
    flags: {wildpath: {conditionEffect: {metadata: row.metadata, definition: row}}}}));
  const actor = {uuid: "Actor.goblin", documentName: "Actor", effects: held.filter(effect => !effect.statuses.has(gone)),
    get statuses() { return new Set(this.effects.flatMap(effect => [...effect.statuses])); },
    async deleteEmbeddedDocuments(_type, ids) { this.effects = this.effects.filter(effect => !ids.includes(effect.id)); return ids; }};
  const lost = held.find(effect => effect.statuses.has(gone));
  lost.parent = actor;
  lost.duration = {remaining};
  const user = {id: "gm"};
  await endEffectsOnStatusChange(lost, {}, {game: {user, users: {activeGM: user}, actors: [actor], scenes: []}});
  return [...actor.statuses];
}

test("Sleep: Incapacitated, then Unconscious on a second failure, both ending with one marker its damage or a shake ends", async () => {
  const definition = sleep();
  valid(definition);
  assert.equal(definition.configuration?.some(choice => choice.id === "effect-choice") ?? false, false, "the save decides, not its caster");
  const [first, marker] = definition.effects;
  assert.deepEqual([first.conditionId, first.repeatSave, first.duration, first.metadata.repeatSave.failures], ["incapacitated", "turnEnd", undefined, 1]);
  const [second] = first.metadata.repeatSave.failed;
  assert.equal(second.conditionId, "unconscious");
  for ( const row of [first, second] ) assert.deepEqual(row.metadata.endsWhen, [{when: "statusEnds", status: "slumber"}]);
  assert.deepEqual([marker.slug, marker.concentration, marker.duration.value, marker.metadata.endsWhen],
    ["slumber", true, 3600, [{when: "statusEnds", status: ["incapacitated", "unconscious"]}, "damaged"]]);

  // On a creature: which effects stay as each goes.
  assert.deepEqual(await run([first, marker], "incapacitated"), [], "a success on the second save ends the spell on it");
  assert.deepEqual(await run([first, marker, second], "incapacitated"), ["slumber", "unconscious"], "a failure leaves it asleep");
  assert.deepEqual(await run([marker, second], "slumber"), [], "damage, a shake or lost Concentration wakes it");

  // Another creature shakes it awake, with no check.
  const creature = (uuid, effects=[]) => ({uuid, items: [], effects, system: {abilities: {}, skills: {}, details: {level: 1}}});
  const sleeper = creature("Actor.goblin", [{id: "marker", name: "Slumber", system: {type: ""}, flags: {wildpath: {conditionEffect: {metadata: marker.metadata}}}}]);
  const free = commonAction(creature("Actor.friend"), "free", {target: sleeper})?.system.definition;
  assert.ok(free, "a friend can");
  assert.equal(free.check ?? null, null);
  assert.equal(commonAction(sleeper, "escape"), null, "the sleeper can't");
});

test("Flesh to Stone: Restrained until three of a kind, then Petrified while the spell lasts; Speed 0 on a success, no choice", async () => {
  const {system: {definition}, flags} = srdItem("flesh-to-stone-phbsplFleshtoSto");
  valid(definition);
  assert.deepEqual(definition.configuration.map(choice => choice.id), ["spell-slot"], "the save decides, not its caster");
  const [restrained, still, marker] = definition.effects;
  const {failed: [petrified], ...counts} = restrained.metadata.repeatSave;
  assert.deepEqual([restrained.conditionId, restrained.saveOutcomePolicy, restrained.repeatSave, restrained.duration, counts, petrified.conditionId],
    ["restrained", "failure", "turnEnd", undefined, {ability: "fortitude", successes: 3, failures: 3}, "petrified"]);
  assert.deepEqual([still.name, still.saveOutcomePolicy, still.concentration, still.duration], ["Unable to Move", "success", undefined,
    {value: 1, units: "rounds", expiry: "sourceTurnStart"}]);
  assert.deepEqual([marker.slug, marker.saveOutcomePolicy, marker.concentration, marker.duration.value], ["flesh-to-stone", "failure", true, 60]);
  assert.deepEqual(await run([restrained, marker], "restrained"), [], "three successes end the spell");
  assert.deepEqual(await run([restrained, marker, petrified], "restrained"), ["flesh-to-stone", "petrified"], "three failures leave it stone");
  assert.deepEqual(await run([marker, petrified], "flesh-to-stone"), [], "lost Concentration frees it");
  assert.deepEqual(await run([marker, petrified], "flesh-to-stone", 0), ["petrified"], "kept for its whole minute, it is stone for good");
  assert.deepEqual(await run([restrained, marker], "flesh-to-stone", 0), [], "one only Restrained then is free");
  assert.deepEqual(flags.wildpath.conversion.notes, []);
});

test("a spell that ends on damage ends every effect of its failure, its Speed 0 too, and one shake ends them all", () => {
  const still = {...effect("effstill00000000", "Stilled"), changes: [{key: "system.attributes.movement.walk", value: 0, type: "downgrade"}]};
  const pattern = text => item("spell", "Pattern", `<p>On a failed save, the target has the Charmed condition for the duration. While Charmed, it has the`
    + ` Incapacitated condition and a Speed of 0. ${text}</p>`, {a: activity("actcast000000000", "save",
    {effects: [{_id: "effcharm00000000"}, {_id: "effstill00000000"}], ...saved})},
  [effect("effcharm00000000", "Patterned", ["charmed", "incapacitated"]), still]).items[0].system.definition;
  const ends = pattern("The spell ends for an affected creature if it takes any damage or if someone else uses an action to shake the creature out of its stupor.");
  valid(ends);
  assert.ok(ends.effects.some(row => row.type === "effect"), "its custom row is there");
  assert.ok(ends.effects.length > 1);
  for ( const row of ends.effects ) assert.deepEqual(row.metadata?.endsWhen, ["damaged"], row.name ?? row.conditionId);
  assert.deepEqual(ends.effects.filter(row => row.metadata.escapeDC).map(row => [row.metadata.escapeDC, row.metadata.escapeByOthers, row.metadata.escapeEndsAll]),
    [["none", "only", true]], "offered once, for all of it");
  for ( const row of pattern("").effects ) assert.equal(row.metadata?.endsWhen, undefined);
});

test("with several activities, only the one whose own words say it ends on damage", () => {
  const rod = item("feat", "Twin Rod", "<p>Lull. The target must succeed on a Wisdom saving throw or have the Charmed condition for 1 minute or until it takes"
    + " any damage.</p><p>Beguile. The target must succeed on a Wisdom saving throw or have the Charmed condition for 1 minute.</p>",
  {a: activity("actlull000000000", "save", {name: "Lull", effects: [{_id: "effcharm00000000"}], ...saved}),
    b: activity("actbeguile000000", "save", {name: "Beguile", effects: [{_id: "effcharm00000000"}], ...saved})},
  [effect("effcharm00000000", "Charmed", ["charmed"])]).items.map(entry => entry.system.definition);
  assert.equal(rod.length, 2);
  assert.deepEqual(rod.map(definition => definition.effects[0].metadata?.endsWhen), [["damaged"], undefined]);
});

test("a charm its caster's side breaks ends on that side's damage only, with no note; one any damage ends still does", () => {
  const charm = until => {
    const {items: [{system: {definition}}], notes} = item("spell", "Test Charm", `<p>One creature must succeed on a Wisdom saving throw or have the`
      + ` Charmed condition until the spell ends or until ${until}.</p>`,
    {a: activity("actcast000000000", "save", {effects: [{_id: "effcharm00000000"}], ...saved})}, [effect("effcharm00000000", "Charmed", ["charmed"])]);
    valid(definition);
    return [definition.effects[0].metadata.endsWhen, notes.filter(note => note.includes("damage"))];
  };
  assert.deepEqual(charm("you or your allies damage it"), [["damagedByAllyOfSource"], []]);
  assert.deepEqual(charm("it takes damage"), [["damaged"], []]);
});

test("the committed SRD: what damage ends, and what it does not", () => {
  const rows = file => srdItem(file).system.definition.effects;
  const damaged = file => rows(file).filter(row => [row.metadata?.endsWhen ?? []].flat().includes("damaged")).map(row => row.conditionId ?? row.name);
  assert.deepEqual(damaged("sleep-phbsplSleep00000"), ["Sleep"]);
  assert.deepEqual(damaged("hypnotic-pattern-phbsplHypnoticPa"), ["charmed", "incapacitated", "Hypnotized"]);
  assert.deepEqual(damaged("abjure-foes-phbpdnAbjureFoes"), ["frightened", "Abjure Foes"]);
  const charm = srdItem("charm-person-phbsplCharmPerso");
  assert.deepEqual([charm.system.definition.effects.map(row => [row.conditionId, row.metadata?.endsWhen]), charm.flags.wildpath.conversion.notes],
    [[["charmed", ["damagedByAllyOfSource"]]], []], "only its caster's side's, and nothing by hand");
  assert.deepEqual(damaged("eyebite-initial-cast-phbsplEyebite000"), ["unconscious"], "not Panicked nor Sickened");
  assert.deepEqual(damaged("calm-emotions-phbsplCalmEmotio"), ["Indifference"], "not Calmed");
  assert.deepEqual(damaged("essence-of-ether-dmgEssenceOfEthe"), ["unconscious"], "the Poisoned stays");
});

test("what its user gets ends once it is Incapacitated, and a Rage bars spells and concentration", () => {
  assertReads(endsWhenIncapacitated, {reads: [
    {name: "a time or", text: "for 1 minute or until you have the Incapacitated condition.", expected: true},
    {name: "after another end", text: "it ends early if you don Heavy armor or have the Incapacitated condition.", expected: true},
    {name: "a reference", text: "until you die or have the &amp;Reference[Incapacitated apply=false] condition", expected: true}
  ], misses: [
    {name: "only Unconscious", text: "Your Rage ends early if you have the Unconscious condition (not just the Incapacitated condition)."},
    {name: "a turned creature's", text: "This effect ends early on the creature if it takes any damage, if you have the Incapacitated condition, or if you die."},
    {name: "given, not an end", text: "On a failed save, you take 6d6 Psychic damage and have the Incapacitated condition until you finish a Long Rest."}
  ]});
  const rage = srdItem("rage-phbbrbRage000000").system.definition;
  assert.deepEqual([rage.ends, rage.effects[0].metadata.endsWhen, rage.effects[0].ruleElements.at(-1).data],
    [{concentration: true}, [{when: "incapacitated", where: {not: {hasFeature: "persistent-rage"}}}, {when: "incapacitated", status: ["unconscious", "dead"]}], {actions: {tagsAny: ["spell"], notTagsAny: ["spell-effect"]}}]);
  valid(rage);
  // A potion that gives "the effect of" a spell is drunk, not cast; one its drinker casts a spell from, and a wand, are not.
  const raging = [{ruleElements: rage.effects[0].ruleElements}];
  const barred = name => Boolean(forbiddingRule(raging, srdItem(name).system.definition, {conditions: []}));
  for ( const name of ["potion-of-speed-haste-1epg8pfsxegr5000", "potion-of-growth-enlarge-reduce-1xz8ofwyz3jsk000",
    "potion-of-mind-reading-detect-thoughts-probe-deeper-1vl8r8e15m6b3y00", "oil-of-slipperiness-grease-1cblc691i2xq8700"] ) {
    assert.equal(barred(name), false, name);
    assert.ok(srdItem(name).system.definition.tags.includes("spell"), "still a spell's effect");
  }
  assert.equal(barred("potion-of-animal-friendship-animal-friendship-14sfk11mp7cp3000"), true);
  assert.equal(barred("wand-of-fireballs-fireball-1jmo8r3pdhyg3000"), true);
  for ( const name of ["superior-defense-phbmnkSuperiorDe", "draconic-flight-phbsptDraconicFl"] ) {
    const {definition} = srdItem(name).system;
    assert.deepEqual([definition.ends, definition.effects[0].metadata.endsWhen], [undefined, ["incapacitated"]], name);
  }
  assert.deepEqual(srdItem("persistent-rage-phbbrbPersistent").flags.wildpath.conversion.notes, []);
});

const srd = (pack, file, name=null) => {
  const document = packed(pack, file);
  const {definition} = (name ? document.items.find(item => item.name === name) : document).system;
  assert.equal(validateActionDefinition(definition).ok, true, file);
  return definition;
};
const modesOn = (effect, domain, {conditions=[], tags=[]}={}) => rollModesFromRuleElements([effect], {domains: [domain], context: {conditions, tags}})
  .map(entry => entry.mode);

test("a failed save weakens every Strength roll and every damage roll (Weakening Breath, Ray of Enfeeblement)", () => {
  assertReads(words => (rules => (rules.length ? rules.flatMap(({data}) => data.domains) : null))(abilityTestRules(words, words)), {reads: [
    {name: "with a die", text: "The target has Disadvantage on Dexterity-based D20 Tests and subtracts 3 (1d6) from its damage rolls.",
      expected: ["attack.agility", "check.agility", "save.agility", "damage"]},
    {name: "alone", text: "It has Disadvantage on Strength-based D20 Tests for the duration.", expected: ["attack.might", "check.might", "save.might"]}
  ], misses: [
    {name: "every test", text: "The target has Disadvantage on D20 Tests."},
    {name: "checks only", text: "The target has Disadvantage on Strength checks and subtracts 1d6 from its damage rolls."}
  ]});
  for ( const [file, faces] of [["gold-dragon-wyrmling-mmGoldDragonWyrm", 4], ["young-gold-dragon-mmYoungGoldDrago", 6],
    ["adult-gold-dragon-mmAdultGoldDrago", 6], ["ancient-gold-dragon-mmAncientGoldDra", 10]] ) {
    const {effects: [weakened]} = srd("srd-creatures", file, "Weakening Breath");
    assert.deepEqual(["attack.might", "check.might", "save.might", "attack.agility"].map(domain => modesOn(weakened, domain)),
      [["disadvantage"], ["disadvantage"], ["disadvantage"], []], file);
    assert.deepEqual(weakened.ruleElements.filter(rule => rule.type !== "RollMode").map(({type, data}) => [type, data.domains, data.expression, data.subtract]),
      [["ExtraDamage", ["damage"], {type: "dice", number: 1, faces}, true]], `${file}: its text's die, and none off Strength checks`);
  }
  for ( const file of ["ray-of-enfeeblement-phbsplRayofEnfee", "staff-of-power-ray-of-enfeeblement-5qac8fa9bj4r0000"] ) {
    const enervated = srd("srd-items", file).effects.find(effect => effect.name === "Enervated");
    assert.deepEqual(["attack.might", "check.might", "save.might"].map(domain => modesOn(enervated, domain)), [["disadvantage"], ["disadvantage"], ["disadvantage"]]);
    assert.equal(enervated.ruleElements.filter(rule => rule.type === "ExtraDamage").length, 1);
  }
});

test("Confusion takes Bonus Actions and Reactions, on the spell and the Glabrezu", () => {
  for ( const definition of [srd("srd-items", "confusion-phbsplConfusion0"), srd("srd-creatures", "glabrezu-mmGlabrezu000000", "Confusion")] ) {
    const [confused] = definition.effects;
    assert.deepEqual(resourceCapsFromRuleElements([confused], {}), {bonus: 0, reaction: 0});
    assert.equal(confused.drawsAtTurnStart, undefined, "its roll is its Trigger's, not the table's too");
  }
});

/** What an effect's own turn Trigger gives its creature for a rolled `total`: the condition and effect rows it keeps. */
function rolledRows(spell, total) {
  const {action} = spell.ruleElements.find(rule => rule.type === "Trigger").data;
  valid(action);
  const plan = planStagedActionResolution({id: "resolution:turn", actorSystem: {resources: {}, pools: []},
    action: {id: action.id, type: "action", name: action.label, system: {definition: action}}, source: {actorId: "ogre", tokenId: "token-ogre"},
    targets: [{id: "ogre", actorId: "ogre", tokenId: "token-ogre", disposition: "friendly"}]});
  assert.equal(plan.state.pendingRequests.length, 1, "one roll");
  const [request] = plan.state.pendingRequests;
  const {rollRequest} = request.payload;
  const {state} = resumeStagedActionResolution({state: plan.state, response: {resolutionId: plan.state.id, requestId: request.id,
    type: RESOLUTION_REQUEST_TYPES.ROLL, value: {requestId: rollRequest.id, resolutionId: plan.state.id, type: rollRequest.type, total}}});
  assert.equal(state.status, "ready-to-commit");
  const given = state.mutationPlans.filter(entry => entry.type === "conditionEffect").map(entry => entry.conditionId);
  return action.effects.filter(row => given.includes(row.slug ?? row.conditionId));
}

test("a Confused creature's d10 caps what it may do that turn and names its row, on the spell and the Glabrezu", () => {
  for ( const {effects: [confused]} of [srd("srd-items", "confusion-phbsplConfusion0"), srd("srd-creatures", "glabrezu-mmGlabrezu000000", "Confusion")] ) {
    const caps = {1: {action: 0}, 2: {action: 0, movement: 0}, 6: {action: 0, movement: 0}, 7: {movement: 0}, 8: {movement: 0}, 9: {}, 10: {}};
    for ( const [total, expected] of Object.entries(caps) ) {
      const rows = rolledRows(confused, Number(total));
      assert.equal(rows.length, 1, total);
      assert.deepEqual(resourceCapsFromRuleElements(rows, {}), expected, total);
      assert.deepEqual([rows[0].duration, rows[0].metadata.endsWhen], [{value: 0, units: "turns", expiry: "turnEnd"},
        [{when: "statusEnds", status: confused.slug}]], "until the end of that turn, or as the spell ends");
    }
    assert.equal(rolledRows(confused, 3)[0].name, "Confusion: The target doesn’t move or take actions.", "the chat card shows its row's text");
  }
});

test("Blink rolls its d6 at the end of each turn, and only 4-6 is the Ethereal Plane until its next turn", async () => {
  const {effects: [blink, ...others]} = srd("srd-items", "blink-phbsplBlink00000");
  assert.deepEqual([others, blink.slug, blink.duration], [[], "blink", {value: 1, units: "minutes"}], "nothing Ethereal as it is cast");
  assert.deepEqual([1, 3, 4, 6].map(total => rolledRows(blink, total).map(row => row.conditionId)), [[], [], ["ethereal"], ["ethereal"]]);
  assert.deepEqual(rolledRows(blink, 5)[0].duration, {value: 1, units: "rounds", expiry: "sourceTurnStart"});

  const ran = [];
  const automation = createFoundryAutomationDispatcher({game: {user: {id: "gm"}, users: {activeGM: {id: "gm"}}}, logger: {warn() {}},
    coordinator: {resolveAuthorityAction: async ({onComplete}) => { onComplete({state: {status: "completed"}}); return {ok: true}; }},
    resolveAction: async ({action}) => { ran.push(action.id); return {ok: true}; }});
  const spell = {id: "spell", name: "Blink", statuses: new Set(["blink"]), system: {ruleElements: blink.ruleElements}, flags: {wildpath: {}}};
  const caster = {id: "a", uuid: "Actor.a", items: [], effects: [spell], statuses: new Set(["blink"]), system: {}};
  await automation.dispatch("turn.started", {actor: caster});
  assert.equal(ran.length, 0, "not as its turn starts");
  await automation.dispatch("turn.ended", {actor: caster});
  await automation.dispatch("turn.ended", {actor: caster});
  assert.equal(ran.length, 2, "once each turn, for as long as it lasts");
  caster.statuses.add("ethereal");
  await automation.dispatch("turn.ended", {actor: caster});
  assert.equal(ran.length, 2, "not while its caster is on that plane already");

  const gone = [];
  const ethereal = {id: "ethereal", statuses: new Set(["ethereal"]), flags: {wildpath: {conditionEffect: {metadata: rolledRows(blink, 6)[0].metadata}}}};
  const holder = {id: "a", uuid: "Actor.a", documentName: "Actor", system: {resources: {health: {}}}, statuses: new Set(["ethereal"]), effects: [ethereal],
    deleteEmbeddedDocuments: async (_type, ids) => { gone.push(...ids); }};
  const user = {id: "gm"};
  await endEffectsOnStatusChange({...spell, parent: holder}, {}, {game: {user, users: {activeGM: user}, actors: [holder], scenes: []}});
  assert.deepEqual(gone, ["ethereal"], "the spell ending brings its caster back");
});

test("behaviorRows and turnEndRoll read only rows and results that cover their dice", () => {
  const rows = parts => behaviorRows({formula: "1d6", results: parts.map(([range, description]) => ({range, description}))});
  assertReads(text => rows([[[4, 6], "The target chooses its behavior."], [[1, 3], text], [[1, 1], ""]])?.[0].resources, {
    reads: [{text: "The target doesn’t move or take actions.", expected: ["action", "movement"]},
      {text: "The target doesn't take an action, and wanders.", expected: ["action"]}, {text: "The target doesn’t move, and strikes.", expected: ["movement"]}],
    misses: [{text: "The target moves and takes the Attack action."}], none: []});
  assert.equal(rows([[[1, 3], "The target doesn’t move."], [[5, 6], "The target acts."]]), null, "a gap");
  assert.equal(behaviorRows(undefined), null);
  const flicker = "Roll 1d6} at the end of each of your turns for the duration. On a roll of";
  assertReads(turnEndRoll, {reads: [{text: `${flicker} 4–6, you vanish.`, expected: {formula: "1d6", rows: [{range: [1, 3], hit: false}, {range: [4, 6], hit: true}]}},
    {text: `${flicker} 1, you vanish.`, expected: {formula: "1d6", rows: [{range: [1, 1], hit: true}, {range: [2, 6], hit: false}]}}],
  misses: [{text: `${flicker} 4–8, you vanish.`}, {text: "Roll 1d6 at the end of each of your turns for the duration."},
    {text: "Roll 1d6 when you cast it. On a roll of 4–6, you vanish."}]});
});

test("Protection from Poison gives Advantage on saves against Poisoned beside its Resistance", () => {
  const {effects: [ward]} = srd("srd-items", "protection-from-poison-phbsplProtection");
  assert.deepEqual([modesOn(ward, "save", {tags: ["against:poisoned"]}), modesOn(ward, "save"), ward.ruleElements[0].type], [["advantage"], [], "GrantResistance"]);
});

test("Giggling Magic takes its text's die off ability checks and attack rolls until the end of the target's next turn", () => {
  for ( const [file, faces] of [["adult-copper-dragon-mmAdultCopperDra", 6], ["ancient-copper-dragon-mmAncientCopperD", 8]] ) {
    const [giggling, ...others] = srd("srd-creatures", file, "Giggling Magic").effects;
    assert.deepEqual([others, giggling.saveOutcomePolicy, giggling.duration], [[], "failure", {value: 1, units: "rounds", expiry: "targetTurnEnd"}]);
    const [{data}] = giggling.ruleElements;
    assert.deepEqual([data.domains, data.valueExpression.right], [["attack", "check"], {type: "dice", number: 1, faces}], file);
  }
});

test("Cacophony gives Disadvantage on checks and attacks only while its target is Deafened", () => {
  const {effects} = srd("srd-creatures", "swarm-of-ravens-mmSwarmOfRavens0", "Cacophony");
  assert.deepEqual(effects.map(effect => [effect.conditionId, effect.saveOutcomePolicy, effect.duration.expiry]),
    [["deafened", "failure", "sourceTurnStart"], [undefined, "failure", "sourceTurnStart"]]);
  for ( const domain of ["attack", "check"] ) assert.deepEqual([modesOn(effects[1], domain, {conditions: ["deafened"]}), modesOn(effects[1], domain)], [["disadvantage"], []]);
  assert.deepEqual(modesOn(effects[1], "save", {conditions: ["deafened"]}), []);
});

test("a Mace of Terror's Frightened creatures make no Opportunity Attacks, until Frightened ends", () => {
  assertReads(noOpportunityWhile, {reads: [
    {text: "While Charmed in this way, a creature stands still, and it can't make Opportunity Attacks.", expected: "charmed"}
  ], misses: [
    {name: "no condition", text: "The target can't make Opportunity Attacks until the start of its next turn."},
    {name: "another sentence", text: "While Charmed in this way, a creature stands still. On a hit, it can't make Opportunity Attacks."}
  ]});
  const {effects} = srd("srd-items", "mace-of-terror-wave-of-terror-1uytjpj1jaeje100");
  assert.deepEqual(effects.map(effect => [effect.conditionId ?? effect.slug, effect.saveOutcomePolicy, effect.repeatSave, effect.metadata?.endsWhen]),
    [["frightened", "failure", "turnEnd", undefined], ["no-opportunity-attacks", "failure", "turnEnd", {when: "statusEnds", status: "frightened"}],
      ["fleeing", "failure", "turnEnd", {when: "statusEnds", status: "frightened"}]], "and, fleeing, have only Dash or an escape as their action");
});

test("Abjure Foes: whoever fails moves, acts or takes a Bonus Action, only one of them, while Frightened; damage ends both", async () => {
  const says = "can do only one of the following on its turns: move, take an action, or take a Bonus Action.";
  assertReads(oneThingWhile, {reads: [
    {text: `While &amp;Reference[Charmed] in this way, a target ${says}`, expected: "charmed"}
  ], misses: [
    {name: "no condition", text: `On a failed save, the target ${says}`},
    {name: "a choice of two", text: "While Charmed in this way, a target can do only one of the following on its turns: move or take an action."}
  ]});
  const definition = srd("srd-items", "abjure-foes-phbpdnAbjureFoes");
  valid(definition);
  const [frightened, limit] = definition.effects;
  assert.deepEqual([frightened.conditionId, limit.saveOutcomePolicy, limit.duration], ["frightened", "failure", frightened.duration], "on a failed save, for as long");
  const caps = (spent, conditions=["frightened"]) => resourceCapsFromRuleElements([limit],
    {conditions, actorSystem: {resources: {movement: {spent: 0}, action: {spent: 0}, bonus: {spent: 0}, ...spent}}});
  assert.deepEqual(caps({}), {}, "its turn begins: any one of the three");
  assert.deepEqual(caps({movement: {spent: 5}}), {action: 0, bonus: 0});
  assert.deepEqual(caps({action: {spent: 1}}), {movement: 0, bonus: 0});
  assert.deepEqual(caps({bonus: {spent: 1}}), {movement: 0, action: 0});
  assert.deepEqual(caps({movement: {spent: 5}}, []), {}, "immune to Frightened: nothing");
  const deleted = [];
  const ogre = {uuid: "Actor.ogre", effects: [frightened, limit].map(({id, metadata}) => ({id, flags: {wildpath: {conditionEffect: {metadata}}}})),
    async deleteEmbeddedDocuments(_type, ids) { deleted.push(...ids); }};
  await endEffectsWhenDamaged({state: {id: "hit", actionDefinition: {id: "strike"}, mutationPlans: [{type: "durabilityDamage",
    target: {uuid: "Scene.s.Token.ogre"}, plan: {ok: true, amount: 3}}]}}, {fromUuid: async () => ({actor: ogre})});
  assert.deepEqual(deleted, ["effect-1", "effect-2"], "both end on damage");
  assert.deepEqual(limit.metadata.endsWhen.at(-1), {when: "statusEnds", status: "frightened"}, "and it ends with Frightened however that ends");
});

test("a Sphinx of Valor's Roars each read their own paragraph: only the Second repeats its save", () => {
  assert.match(activityText({system: {description: {value: "<p>It roars (once a day):</p><p>First Roar.</p><p>One.</p><p>Second Roar.</p><p>Two.</p>"},
    activities: {a: {name: "First Roar: Save"}, b: {name: "Second Roar: Save"}}}}, {name: "First Roar: Save"}), /^First Roar\. One\. $/u);
  assert.deepEqual(["First", "Second", "Third"].map(which => srd("srd-creatures", "sphinx-of-valor-mmSphinxOfValor0", `Roar (${which} Roar: Save)`)
    .effects.map(({conditionId, repeatSave}) => [conditionId, repeatSave])), [[["frightened", undefined]], [["paralyzed", "turnEnd"]], [["prone", undefined]]]);
});

test("Dust of Sneezing and Choking's save is repeated at the end of each turn, its words a link's label", () => {
  assert.deepEqual(srd("srd-items", "dust-of-sneezing-and-choking-dmgDustOfSneezin").effects.map(({conditionId, slug, repeatSave}) => [conditionId ?? slug, repeatSave]),
    [["incapacitated", "turnEnd"], ["suffocating", "turnEnd"]]);
});

test("a Harpy's Luring Song lasts while it concentrates, on Humanoids and Giants, each repeating its save", () => {
  const {targeting, effects} = srd("srd-creatures", "harpy-mmHarpy000000000", "Luring Song");
  assert.deepEqual(targeting.eligible, {oneOf: {path: "actor.system.details.type", values: ["humanoid", "giant"]}});
  assert.deepEqual(effects.slice(0, 2).map(({conditionId, duration, concentration, repeatSave}) => [conditionId, duration, concentration, repeatSave]),
    [["charmed", undefined, true, "turnEnd"], ["incapacitated", undefined, true, "turnEnd"]]);
  // A later success gives the 24-hour immunity the first one does; the song ending gives none.
  const [immune, marker] = ["Luring Song: immune", "Luring Song"].map(name => effects.find(effect => effect.name === name));
  assert.deepEqual([marker.saveOutcomePolicy, marker.concentration, marker.repeatSave, marker.endsWhen], ["failure", true, "turnEnd", undefined]);
  const [{data}] = marker.ruleElements;
  assert.deepEqual([data.event, data.triggerPredicate], ["effect.ended", {equals: {path: "event.data.endedBy", value: "repeatSave"}}]);
  const {id: _given, ...given} = data.action.effects[0];
  const {id: _first, saveOutcomePolicy: _policy, ...first} = immune;
  assert.deepEqual(given, first);
});

test("Antipathy/Sympathy: the target carries the area, whose chosen type of creature saves, is moved and is freed with the spell", () => {
  const definition = srd("srd-items", "antipathy-sympathy-cast-phbsplAntipathyS");
  assert.equal(validateActionDefinition(definition).ok, true);
  const {effectiveDefinition} = resolveActionConfiguration({definition, actorSystem: {resources: {action: {value: 1, max: 1}}, pools: [{id: "spell-slot.8", value: 1, max: 1}]},
    choices: {"spell-slot": "spell-slot.8", "effect-choice": "effect-option-2", "creature-type": "dragon"}}).configuration;
  assert.deepEqual(effectiveDefinition.effects.map(({slug}) => slug), ["sympathy"]);
  const [rule] = effectiveDefinition.effects[0].ruleElements;
  assert.deepEqual(validateCarriedArea(rule), {ok: true, errors: []});
  const {action} = rule.data.area.persistence.triggers[0];
  assert.deepEqual(action.targeting.eligible, {equals: {path: "actor.system.details.type", value: "dragon"}});
  assert.equal(action.save.dc.fromSource, true, "its caster's DC, frozen as the effect lands");
  const [charmed, drawn, immune] = action.effects;
  assert.deepEqual([charmed.conditionId, charmed.metadata.endsWhen, charmed.repeatOnDamage, charmed.metadata.repeatSave.damageFrom],
    ["charmed", [{when: "statusEnds", of: "source", status: "sympathy"}], true, "giver"]);
  assert.deepEqual(drawn.ruleElements[0].data, {move: "toward", forced: true});
  // One it holds is not asked again; one that saved is left alone for a minute.
  assert.deepEqual(drawn.ruleElements[1], immune.ruleElements[0]);
  assert.deepEqual([immune.saveOutcomePolicy, immune.duration], ["success", {value: 1, units: "minutes"}]);
  const antipathy = definition.effects[0].ruleElements[0].data.area.persistence.triggers[0].action.effects;
  assert.deepEqual([antipathy[0].conditionId, antipathy[0].repeatOnDamage, antipathy[1].ruleElements[0].data], ["frightened", undefined, {move: "away", forced: true}]);
});

test("Irresistible Dance gives its creature an Action repeating the save at its caster's DC, a success ending all of it", async () => {
  const {effects} = srd("srd-items", "irresistible-dance-phbsplOttosIrres");
  const [charmed, dance, short] = effects;
  assert.deepEqual([charmed.grantedActions, charmed.repeatSave, dance.repeatSave, short.grantedActions], [undefined, undefined, undefined, undefined]);
  const landed = (id, conditionId, definition, group) => ({id, name: id, system: {level: 1}, statuses: new Set([conditionId]), flags: {wildpath: {conditionEffect: {conditionId, definition,
    sourceRef: "Actor.caster", metadata: {actionDefinitionId: group}}}}});
  const caster = {system: {spellcasting: {modifier: 5}, attributes: {proficiency: 4}, details: {level: 11}}};
  const {items: [item], refused} = effectGrantedItems(landed("dance", dance.slug, dance, "dance"), {fromUuidSync: () => caster, randomID: () => "granted"});
  assert.deepEqual(refused, []);
  const {costs, save, tags, ends} = item.system.definition;
  assert.deepEqual([costs, save, tags], [{allOf: [{capability: "action", amount: 1}]}, {ability: "wits", dc: {value: 17}, against: ["charmed"]}, ["magical"]],
    "magic, but not a spell cast");
  const afterSave = async success => {
    const target = {tokenId: "dancer", actorId: "dancer"};
    const actor = {uuid: "Actor.dancer", effects: [landed("charmed", "charmed", {}, "dance"), landed("dance", dance.slug, dance, "dance"), landed("other", "charmed", {}, "other")],
      deleteEmbeddedDocuments: async (_type, ids) => { actor.effects = actor.effects.filter(effect => !ids.includes(effect.id)); }};
    const token = {id: "dancer", name: "Dancer", actor};
    token.parent = {tokens: new Map([["dancer", token]])};
    const previous = globalThis.ChatMessage;
    globalThis.ChatMessage = {create: async data => data};
    try {
      await endEffectsOnTargets({state: {actionDefinition: {...item.system.definition, ends}, source: {tokenRef: "dancer"}, targets: [target],
        results: {saveResolution: {results: [{ok: true, success, target}]}}}}, {fromUuid: async () => token, game: {actors: [], scenes: []}});
    } finally {
      globalThis.ChatMessage = previous;
    }
    return actor.effects.map(effect => effect.id);
  };
  assert.deepEqual([await afterSave(false), await afterSave(true)], [["charmed", "dance", "other"], ["other"]]);
});

test("the SRD's compulsions move their creatures: who, when and at what cost, as each text says", () => {
  const compels = name => srd("srd-items", name).effects.flatMap(effect => (effect.ruleElements ?? []).filter(rule => rule.type === "Compel").map(rule => [effect.slug, rule.data]));
  const flees = ["fleeing", {move: "away", forced: true, dash: true}];
  for ( const name of ["fear-phb", "mace-of-terror-wave", "wand-of-fear-fear"] ) assert.deepEqual(compels(name), [flees], name);
  const allowed = name => srd("srd-items", name).effects.find(({slug}) => slug === "fleeing").ruleElements[0].data.actions.all[1].notTagsAny;
  assert.deepEqual([allowed("mace-of-terror-wave").includes("id:common:dodge"), allowed("fear-phb").includes("id:common:dodge")], [true, false]);
  assert.deepEqual(compels("dissonant-whispers"), [["must-flee", {move: "away", forced: true, reaction: true}]]);
  const compulsion = srd("srd-items", "compulsion-phb");
  const [charm, own] = compulsion.effects;
  assert.deepEqual([charm.metadata.repeatSave, charm.repeatSave, own.appliesTo, own.concentration], [{}, undefined, "source", true]);
  const direct = own.grantedActions[0].system.definition;
  assert.deepEqual(validateActionDefinition(direct).errors, []);
  assert.deepEqual([direct.costs.allOf[0].capability, direct.targeting.sourceCondition, direct.configuration[0].options.length], ["bonus-action", compulsion.id, 8]);
  assert.deepEqual(direct.effects[2].ruleElements[0].data, {heading: "east", forced: true, saves: "charmed"});
  const song = srd("srd-creatures", "harpy-mm", "Luring Song");
  const [lure] = song.effects.find(({slug}) => slug === "lured").ruleElements;
  assert.deepEqual([lure.data, lure.predicate], [{move: "within", feet: 5, forced: true}, {hasCondition: "charmed"}], "never one Immune to Charmed");
  assert.ok(song.effects.filter(effect => effect.saveOutcomePolicy === "failure").every(effect => effect.repeatOnDamage && (effect.metadata.repeatSave.damageFrom === "others")));
});
