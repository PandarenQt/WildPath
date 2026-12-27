import {test} from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {withCastOptions as withMetamagic} from "../module/helpers/cast-options.mjs";
import {resolveActionConfiguration} from "../module/helpers/action-configuration.mjs";
import {withTestOffers} from "../module/resolvers/foundry-multiplayer-runtime.mjs";
import {createPromptViewModel} from "../module/helpers/prompt-view-models.mjs";

const spell = prefix => JSON.parse(fs.readFileSync(`packs/_source/srd-items/${fs.readdirSync("packs/_source/srd-items")
  .find(file => file.startsWith(`${prefix}-`))}`, "utf8")).system.definition;
const feature = prefix => JSON.parse(fs.readFileSync(`packs/_source/srd-items/${fs.readdirSync("packs/_source/srd-items")
  .find(file => file.startsWith(`${prefix}-spell-phbmmo`))}`, "utf8"));
const sorcerer = (known, {points=5, flags={}}={}) => ({uuid: "Actor.sorc", flags,
  items: known.map(option => feature(option)),
  system: {resources: {action: {value: 1, max: 1}, bonus: {value: 1, max: 1}},
    pools: [{id: "font-of-magic", value: points, max: 5}, {id: "spell-slot.3", value: 2, max: 2}]}});
const options = definition => definition.configuration.find(choice => choice.id === "metamagic")?.options.map(option => option.id);

test("Metamagic: a sorcerer's spells offer the options it knows, and a non-sorcerer's are unchanged", () => {
  const fireBolt = spell("fire-bolt");
  assert.deepEqual(options(withMetamagic(fireBolt, sorcerer(["quickened", "careful", "seeking"]))), ["none", "quickened"],
    "known options only; Seeking is a reroll offer instead; Careful only for a spell with a save");
  assert.deepEqual(options(withMetamagic(spell("fireball"), sorcerer(["careful", "heightened"]))), ["none", "heightened", "careful"]);
  assert.equal(withMetamagic(fireBolt, {items: [], system: {pools: []}}), fireBolt);
  assert.equal(withMetamagic(fireBolt, sorcerer(["quickened"], {points: 0})), fireBolt, "no Sorcery Points");
  assert.equal(options(withMetamagic(spell("fireball"), sorcerer(["quickened", "careful"], {points: 1}))).includes("quickened"), false,
    "Quickened's 2 points are more than it has");
  assert.deepEqual(options(withMetamagic(fireBolt, sorcerer(["transmuted"]))),
    ["none", "transmuted-acid", "transmuted-cold", "transmuted-lightning", "transmuted-poison", "transmuted-thunder"]);
  assert.equal(options(withMetamagic(spell("fireball"), sorcerer(["twinned"]))), undefined, "Fireball targets no more creatures: no choice");
});

test("Metamagic: Quickened Fireball costs a Bonus Action, its slot and 2 points; not after another slot spell this turn", () => {
  const actor = sorcerer(["quickened"]);
  const read = withMetamagic(spell("fireball"), actor);
  const resolved = resolveActionConfiguration({definition: read, actorSystem: actor.system,
    choices: {"spell-slot": {resourceId: "spell-slot.3"}, metamagic: "quickened"}});
  assert.equal(resolved.ok, true, JSON.stringify(resolved.errors));
  const costs = JSON.stringify(resolved.configuration.effectiveDefinition.costs);
  assert.ok(costs.includes("bonus-action") && !costs.includes("\"action\"") && costs.includes("spell-slot.3") && costs.includes("font-of-magic"), costs);
  const previous = globalThis.game;
  globalThis.game = {combat: {started: true, id: "c", round: 2, turn: 1}};
  try {
    assert.deepEqual(options(withMetamagic(spell("fireball"), sorcerer(["quickened", "careful"], {flags: {wildpath: {slotSpellTurn: "c:2:1"}}}))),
      ["none", "careful"]);
  } finally { globalThis.game = previous; }
});

test("Metamagic: Twinned Hold Person at level 3 holds 3; Distant doubles its range; Extended doubles Bless", () => {
  const actor = sorcerer(["twinned", "distant", "extended"]);
  const hold = withMetamagic(spell("hold-person"), actor);
  const twinned = resolveActionConfiguration({definition: hold, actorSystem: actor.system,
    choices: {"spell-slot": {resourceId: "spell-slot.3"}, metamagic: "twinned"}});
  assert.equal(twinned.ok, true, JSON.stringify(twinned.errors));
  assert.equal(twinned.configuration.effectiveDefinition.targeting.count, 3);
  const distant = resolveActionConfiguration({definition: hold, actorSystem: actor.system,
    choices: {"spell-slot": {resourceId: "spell-slot.3"}, metamagic: "distant"}});
  assert.equal(distant.configuration.effectiveDefinition.range.normal.value, 120);
  assert.equal(withMetamagic(spell("dimension-door-teleport"), sorcerer(["distant"])).configuration?.some(choice => choice.id === "metamagic") ?? false,
    false, "Dimension Door's 5-ft range is its passenger's reach, not its 500-ft teleport: no Distant Spell");
  const bless = resolveActionConfiguration({definition: withMetamagic(spell("bless"), actor), actorSystem: actor.system,
    choices: {"spell-slot": {resourceId: "spell-slot.3"}, metamagic: "extended"}});
  assert.equal(bless.ok, true, JSON.stringify(bless.errors));
  assert.equal(bless.configuration.effectiveDefinition.effects[0].duration.value, 120);
});

test("Metamagic: Twinned Etherealness at 7th level takes three willing creatures within 10 feet, as an 8th-level slot does", () => {
  const actor = sorcerer(["twinned"]);
  actor.system.pools.push({id: "spell-slot.7", value: 1, max: 1});
  const definition = withMetamagic(spell("etherealness"), actor);
  const at7 = metamagic => resolveActionConfiguration({definition, actorSystem: actor.system,
    choices: {"spell-slot": {resourceId: "spell-slot.7"}, metamagic}}).configuration.effectiveDefinition;
  const {targeting, range} = at7("twinned");
  assert.deepEqual([targeting.type, targeting.count, targeting.notHostile, range.type, range.normal], ["multiple", 3, true, "ranged",
    {value: 10, unit: "ft"}]);
  assert.deepEqual([at7("none").targeting.type, at7("none").range.type], ["self", "self"], "without it, its caster alone");
});

test("Seeking Spell (a test offer): a missed spell attack may be rerolled for 1 Sorcery Point, by a sorcerer who knows it", () => {
  const actor = sorcerer(["seeking"]);
  const spellAttack = {tags: ["spell"]};
  const offer = withTestOffers(null, actor, actor.system, null, "attack", spellAttack);
  assert.equal(offer.options.length, 1);
  assert.equal(offer.options[0].addDice, undefined, "a reroll, nothing added");
  assert.ok(offer.options[0].plan, "paid from Font of Magic");
  assert.equal(withTestOffers(null, actor, actor.system, null, "attack", {tags: ["weapon"]}), null, "a spell's attack only");
  assert.equal(withTestOffers(null, sorcerer(["careful"]), sorcerer(["careful"]).system, null, "attack", spellAttack), null);
  assert.equal(withTestOffers(null, actor, sorcerer(["seeking"], {points: 0}).system, null, "attack", spellAttack), null);
  // A 2014 Seeking Spell's `amount`: 2 points, so not with 1.
  const legacy = sorcerer(["seeking"], {points: 1});
  legacy.items[0].flags.wildpath.testOffer.amount = 2;
  assert.equal(withTestOffers(null, legacy, legacy.system, null, "attack", spellAttack), null, "2 points, with 1 left");
  legacy.system.pools[0].value = 2;
  assert.equal(withTestOffers(null, legacy, legacy.system, null, "attack", spellAttack).options.length, 1);
});

test("a reroll, or Advantage before the d20, paid from the Action's own pool is offered only when it can pay both", async () => {
  const {planStagedActionResolution, resumeStagedActionResolution} = await import("../module/resolvers/action-pipeline-resolver.mjs");
  const definition = {schemaVersion: 1, id: "action:bolt", label: "Bolt", tags: ["spell"], costs: {allOf: [{capability: "font-of-magic", amount: 2}]},
    targeting: {type: "single", required: true, count: 1}, attack: {type: "ranged", statistic: "spell"}};
  const asked = (points, payerRef="Actor.sorc", mode=false) => {
    const actor = sorcerer(["seeking"], {points});
    const offer = withTestOffers(null, actor, actor.system, null, "attack", {tags: ["spell"]});
    const options = offer.options.map(option => ({...option, payerRef, ...(mode ? {add: "advantage"} : {})}));
    const {state} = planStagedActionResolution({id: "resolution:bolt", actorSystem: actor.system, source: {actorId: "sorc", actorRef: "Actor.sorc"},
      action: {id: definition.id, type: "action", name: "Bolt", system: {definition}}, targets: [{id: "t", actorId: "t", tokenId: "tok", disposition: "enemy"}],
      attack: {defense: 15, ...(mode ? {rollModeOffer: {chooser: "source-controller", options}} : {inspiration: {...offer, options}})}});
    if ( mode ) return state.pendingRequests[0].type === "choice";
    const roll = state.pendingRequests[0].payload.rollRequest;
    const {state: missed} = resumeStagedActionResolution({state, response: {resolutionId: state.id, requestId: roll.id, type: "roll",
      value: {requestId: roll.id, resolutionId: state.id, type: roll.type, natural: 3, total: 3}}});
    return missed.pendingRequests[0]?.type === "choice";
  };
  assert.deepEqual([asked(2), asked(3)], [false, true], "2 for the Action and 1 for the reroll");
  assert.equal(asked(2, "Actor.friend"), true, "another creature pays from its own pool");
  assert.deepEqual([asked(2, "Actor.sorc", true), asked(3, "Actor.sorc", true)], [false, true], "before the d20 too");
});

test("Metamagic: Extended doubles to 24 hours at most, with Advantage on Concentration; only for 1 minute or longer", () => {
  const actor = sorcerer(["extended", "subtle"]);
  const lasting = hours => ({schemaVersion: 1, id: "action:lasting", label: "Lasting", tags: ["spell", "component:verbal", "component:somatic"],
    costs: {allOf: [{capability: "action", amount: 1}]}, targeting: {type: "self"}, concentration: {duration: {value: hours, units: "hours"}},
    effects: [{id: "effect-1", type: "effect", name: "Lasting", duration: {value: hours, units: "hours"}}]});
  const extended = hours => resolveActionConfiguration({definition: withMetamagic(lasting(hours), actor), actorSystem: actor.system,
    choices: {metamagic: "extended"}}).configuration.effectiveDefinition;
  assert.deepEqual([extended(8).effects[0].duration.value, extended(16).effects[0].duration.value, extended(16).concentration.duration.value],
    [16, 24, 24], "8 hours doubles to 16; 16 hours stops at 24");
  assert.equal(extended(8).concentration.advantage, true);
  assert.deepEqual(extended(8).effects[0].ruleElements ?? [], [], "a target's effect gains no Advantage");
  // A marker its caster holds by concentration (Control Weather's) carries the Advantage in place of bare concentration.
  const marked = {...lasting(8), concentration: null, effects: [{...lasting(8).effects[0], appliesTo: "source", concentration: true, ruleElements: []}]};
  const markedExtended = resolveActionConfiguration({definition: withMetamagic(marked, actor), actorSystem: actor.system,
    choices: {metamagic: "extended"}}).configuration.effectiveDefinition;
  assert.deepEqual(markedExtended.effects[0].ruleElements.map(rule => [rule.type, rule.data.domains, rule.data.mode]),
    [["RollMode", ["concentration"], "advantage"]]);
  const instant = {...lasting(1), concentration: null, effects: [{id: "effect-1", type: "effect", name: "Brief", duration: {value: 5, units: "rounds"}}]};
  assert.equal(options(withMetamagic(instant, actor)).includes("extended"), false, "30 seconds: not Extended");
  // Subtle: its components go, so Counterspell can't see it; a costly material would stay.
  const subtle = resolveActionConfiguration({definition: withMetamagic(lasting(1), actor), actorSystem: actor.system,
    choices: {metamagic: "subtle"}}).configuration.effectiveDefinition;
  // It carries its option's tags too (add-tags), which action.completed reads.
  assert.deepEqual(subtle.tags, ["spell", "component:none", "metamagic", "metamagic:subtle"]);
});

test("Metamagic: what its rules forbid (a level 1+ spell after a Quickened one) is greyed on the bar, with the reason", async () => {
  const {actionBarContext} = await import("../module/helpers/action-bar-context.mjs");
  const {actionTags} = await import("../module/helpers/rule-elements.mjs");
  const item = (id, prefix) => ({id, type: "action", name: id, system: {definition: spell(prefix)}});
  const actor = {name: "Sorcerer", flags: {}, effects: [], items: [item("bolt", "fire-bolt"), item("ball", "fireball")],
    system: {resources: {action: {value: 1, max: 1}, bonus: {value: 1, max: 1}, reaction: {value: 1, max: 1}}, pools: [{id: "spell-slot.3", value: 2, max: 2}]},
    forbiddingRule: definition => (actionTags(definition).includes("spell:leveled") ? {reason: "WILDPATH.REFUSAL.Quickened", name: "quickened"} : null)};
  const action = id => actionBarContext({actor}).groups.flatMap(group => group.actions).find(entry => entry.id === id);
  assert.deepEqual([action("bolt").enabled, action("ball").enabled], [true, false]);
  assert.deepEqual(action("ball").reason, {key: "WILDPATH.REFUSAL.Quickened", name: "Sorcerer", by: "quickened"});
});

test("Metamagic's and a damage-type choice's options reach the dialog through lang/en.json, a damage type localized inside", async () => {
  const {promptActionConfiguration} = await import("../module/adapters/foundry-v14-prompt-adapter.mjs");
  const lang = JSON.parse(fs.readFileSync("lang/en.json", "utf8"));
  // Upper case marks text that came from the lang file; a hard-coded English label would stay as written.
  const lookup = key => key.split(".").reduce((node, part) => node?.[part], lang)?.toUpperCase?.() ?? key;
  const previous = globalThis.game;
  globalThis.game = {i18n: {has: key => typeof lookup(key) === "string" && lookup(key) !== key, localize: lookup, format: (key, data) => lookup(key).replace(/\{(\w+)\}/gu, (_, name) => String(data[name.toLowerCase()]))}};
  try {
    let shown = "";
    const DialogV2 = {input: async options => { shown += options.content; return null; }};
    const actor = sorcerer(["quickened", "transmuted", "empowered"]);
    await promptActionConfiguration({definition: withMetamagic(spell("fire-bolt"), actor), actorSystem: actor.system, DialogV2});
    for ( const text of ["QUICKENED SPELL (2 POINTS)", "TRANSMUTED SPELL: ACID (1 POINT)", "EMPOWERED SPELL: REROLL 1 DAMAGE DIE (1 POINT)", ">NO<"] ) {
      assert.ok(shown.includes(text), text);
    }
    const breath = {schemaVersion: 1, id: "action:breath", label: "Breath", costs: {allOf: [{capability: "action", amount: 1}]},
      targeting: {type: "area"}, area: {shape: "cone", size: {value: 15, unit: "ft"}}, save: {ability: "agility", dc: {value: 13}},
      damage: [{id: "damage-1", damageType: "acid", expression: {type: "dice", number: 2, faces: 6}}], configuration: [{id: "type", type: "damage-type", label: "Type",
        required: true, allowedDamageTypes: ["acid", "eldritch-fire"], effects: [{type: "replaceDamageType", componentIds: ["damage-1"], damageTypeChoiceId: "type"}]}]};
    await promptActionConfiguration({definition: breath, actorSystem: actor.system, DialogV2});
    assert.ok(shown.includes(">ACID<"), "a damage type by its lang key");
    assert.ok(shown.includes(">Eldritch Fire<"), "a homebrew type with no key by its id");
    assert.equal(shown.includes("WILDPATH."), false, "no raw key");
  } finally {
    globalThis.game = previous;
  }
});

test("Empowered Spell: a choice beside the other option; its lowest damage die below average is rolled again", async () => {
  const {planStagedActionResolution, resumeStagedActionResolution} = await import("../module/resolvers/action-pipeline-resolver.mjs");
  const actor = sorcerer(["quickened", "empowered"]);
  const burst = {schemaVersion: 1, id: "action:burst", label: "Burst", tags: ["spell"], costs: {allOf: [{capability: "action", amount: 1}]},
    targeting: {type: "single", required: true, count: 1}, damage: [{id: "fire", expression: {type: "dice", number: 4, faces: 6}, damageType: "fire"}]};
  const read = withMetamagic(burst, actor);
  assert.deepEqual(read.configuration.map(choice => choice.id), ["metamagic", "empowered"], "it stacks with another option");
  const {configuration} = resolveActionConfiguration({definition: read, actorSystem: actor.system, choices: {metamagic: "quickened", empowered: "empowered"}});
  assert.equal(configuration.effectiveDefinition.metadata.empowered, 1, "max(1, Presence modifier)");
  assert.ok(JSON.stringify(configuration.effectiveDefinition.costs).includes("font-of-magic"));
  const target = {id: "t", actorId: "actor-t", tokenId: "tok", disposition: "enemy"};
  const victim = {id: "actor-t", uuid: "Actor.actor-t", system: {resources: {health: {value: 40, max: 40}}}};
  const actors = {"actor-t": victim, "Actor.actor-t": victim, "actor:actor-t": victim, t: victim, tok: victim};
  let state = planStagedActionResolution({id: "resolution:empowered", actorSystem: {resources: {action: {value: 1, max: 1}}, pools: []},
    action: {id: burst.id, type: "action", name: "Burst", system: {definition: {...burst, metadata: {empowered: 1}}}}, source: {actorId: "sorc"},
    targets: [target], durability: true, targetActors: actors}).state;
  const answer = (dice, total) => {
    const request = state.pendingRequests[0];
    const roll = request.payload.rollRequest;
    state = resumeStagedActionResolution({state, response: {resolutionId: state.id, requestId: request.id, type: request.type,
      value: {requestId: roll.id, resolutionId: state.id, type: roll.type, total, dice: [{number: dice.length, faces: 6,
        results: dice.map(result => ({result, active: true}))}]}}, services: {targetActors: actors}}).state;
    return roll;
  };
  answer([1, 4, 6, 5], 16);
  const reroll = answer([6], 6);
  assert.equal(reroll.formula, "1d6", "only the 1 (below the average 3.5) is rolled again");
  const damage = state.mutationPlans.find(entry => entry.type === "durabilityDamage");
  assert.equal(damage.plan.amount, 21, "16 with the 1 become a 6");
});

test("Empowered Spell on two sizes of dice (Ice Storm) rolls each size's low dice again and counts both", async () => {
  const {planStagedActionResolution, resumeStagedActionResolution} = await import("../module/resolvers/action-pipeline-resolver.mjs");
  const definition = {schemaVersion: 1, id: "action:storm", label: "Storm", tags: ["spell"], costs: {allOf: []}, metadata: {empowered: 3},
    targeting: {type: "single", required: true, count: 1}, damage: [
      {id: "ice", expression: {type: "dice", number: 2, faces: 10}, damageType: "bludgeoning"},
      {id: "cold", expression: {type: "dice", number: 4, faces: 6}, damageType: "cold"}]};
  let state = planStagedActionResolution({id: "resolution:storm", actorSystem: {resources: {}, pools: []}, source: {actorId: "sorc"},
    targets: [{id: "t", actorId: "actor-t", tokenId: "tok", disposition: "enemy"}],
    action: {id: definition.id, type: "action", name: "Storm", system: {definition}}}).state;
  const formulas = [];
  for ( const dice of [[2, 9], [1, 1, 5, 6], [8], [4, 3]] ) {
    const request = state.pendingRequests[0];
    const roll = request.payload.rollRequest;
    formulas.push(roll.formula);
    state = resumeStagedActionResolution({state, response: {resolutionId: state.id, requestId: request.id, type: request.type,
      value: {requestId: roll.id, resolutionId: state.id, type: roll.type, total: dice.reduce((sum, die) => sum + die, 0),
        dice: [{number: dice.length, faces: roll.definition.dice[0].faces, results: dice.map(result => ({result, active: true}))}]}}}).state;
  }
  assert.deepEqual(state.errors, []);
  assert.deepEqual(formulas.slice(2), ["1d10", "2d6"]);
  assert.deepEqual(state.input.damage.components.map(component => component.amount), [17, 18], "8 + 9 and 4 + 3 + 5 + 6");
  assert.equal(state.rollResults.length, 4, "each roll is recorded once");
});

test("Empowered Spell on a typed total asks what each die shows, then rolls the low one again", async () => {
  const {planStagedActionResolution, resumeStagedActionResolution} = await import("../module/resolvers/action-pipeline-resolver.mjs");
  const target = {id: "t", actorId: "actor-t", tokenId: "tok", disposition: "enemy"};
  const definition = {schemaVersion: 1, id: "action:burst", label: "Burst", costs: {allOf: []}, metadata: {empowered: 1},
    targeting: {type: "single", required: true, count: 1},
    damage: [{id: "fire", expression: {type: "add", terms: [{type: "dice", number: 2, faces: 8}, {type: "dice", number: 1, faces: 4}, 3]}, damageType: "fire"}]};
  let state = planStagedActionResolution({id: "resolution:typed", actorSystem: {resources: {}, pools: []}, source: {actorId: "sorc"}, targets: [target],
    action: {id: definition.id, type: "action", name: "Burst", system: {definition}}}).state;
  const request = () => state.pendingRequests[0];
  const answer = value => { state = resumeStagedActionResolution({state, response: {resolutionId: state.id, requestId: request().id, type: request().type, value}}).state; };
  const total = value => { const roll = request().payload.rollRequest; answer({requestId: roll.id, resolutionId: state.id, type: roll.type, total: value}); return roll.formula; };
  total(16);
  const [control] = createPromptViewModel(request()).controls;
  assert.deepEqual([control.labelData, control.instances, control.options.map(option => [option.id, option.label, option.labelData])],
    [{total: 13, formula: "2d8+1d4"}, 8, [8, 8, 4].map((faces, index) => [`die-${index}`, "WILDPATH.PROMPT.DieNumber", {number: index + 1, faces}])]);
  const shown = (...faces) => answer({choices: {[control.choiceId]: Object.fromEntries(faces.map((face, index) => [`die-${index}`, face]))}});
  shown(8, 1, 3);
  assert.equal(request().type, "choice", "12 is not 13: asked again");
  answer({choices: {[request().payload.id]: {"die-0": 8, "die-1": 2, "die-2": 3}}});
  assert.equal(total(7), "1d8");
  assert.equal(state.input.damage.components[0].amount, 21);
});

test("Metamagic: Transmuted on a spell of several listed types (Prismatic Spray's rays) changes one of them", () => {
  const read = withMetamagic(spell("prismatic-spray-cast"), sorcerer(["transmuted"]));
  const ids = options(read);
  assert.equal(ids.length, 1 + (5 * 5), "each ray's type to each other listed type");
  assert.ok(ids.includes("transmuted-fire-cold") && ids.includes("transmuted-fire-thunder") && !ids.includes("transmuted-fire-fire"));
  const fireToCold = read.configuration.find(choice => choice.id === "metamagic").options.find(option => option.id === "transmuted-fire-cold");
  assert.deepEqual(fireToCold.effects.find(effect => effect.type === "replace-damage-type"),
    {type: "replace-damage-type", damageType: "cold", componentIds: ["damage-1-fire"]}, "the red ray only");
  assert.equal(fireToCold.label, "WILDPATH.METAMAGIC.TransmutedFromOne");
});
