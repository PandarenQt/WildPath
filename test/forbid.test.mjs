import {test} from "node:test";
import assert from "node:assert/strict";
import {setGlobals} from "./fixtures/restore-globals.mjs";
import "./fixtures/foundry-actor-globals.mjs";
import {srdItem} from "./fixtures/packed.mjs";

const {default: WildPathActor, invalidateRules} = await import("../module/documents/actor.mjs");
const {restTags} = await import("../module/helpers/combat.mjs");
const {evaluateRuleElement, actionFacts, actionTags} = await import("../module/helpers/rule-elements.mjs");
const {WILDPATH} = await import("../module/config.mjs");

const creature = ({effects=[], items=[], statuses=[], system={}, ...rest}={}) => {
  const actor = Object.assign(Object.create(WildPathActor.prototype), {id: "caster", uuid: "Actor.caster", name: "Ana",
    effects, items, statuses: new Set(statuses), flags: {}, system, ...rest});
  actor.allApplicableEffects = () => effects;
  return actor;
};
const effect = (name, ruleElements) => ({name, disabled: false, isSuppressed: false, system: {ruleElements}});
const forbid = actions => ({schemaVersion: 1, id: "forbid", type: "Forbid", data: {actions}});
const spell = (...components) => ({id: "action:spell", tags: ["spell", ...components.map(component => `component:${component}`)]});
const strike = {id: "action:strike", tags: [], attack: {type: "melee"}};
const dash = {id: "common:dash", tags: []};

test("a Forbid needs a valid actions predicate, and an Action's tags include attack when it makes an attack roll", () => {
  assert.equal(evaluateRuleElement(forbid({tagsAny: ["spell"]})).ok, true);
  assert.equal(evaluateRuleElement(forbid(null)).ok, false, "no predicate");
  assert.equal(evaluateRuleElement(forbid({castsSpells: true})).ok, false, "an unknown predicate key");
  assert.deepEqual(actionTags(strike), ["attack", "attack:melee", "id:action:strike"], "its attack's type too");
  assert.deepEqual(actionTags({id: "action:bow", tags: [], attack: {type: "ranged", statistic: "weapon"}}),
    ["attack", "attack:ranged", "attack:weapon", "id:action:bow"], "and its statistic (Fast Hands leaves a weapon's attack out)");
  assert.deepEqual(actionTags({id: "action:blink", tags: [], teleport: {distance: 30}}), ["teleport", "id:action:blink"],
    "teleport when it teleports (Dimensional Shackles)");
  assert.deepEqual(actionTags(spell("verbal")), ["spell", "component:verbal", "id:action:spell"]);
  assert.deepEqual(actionTags({id: "common:dash", tags: [], costs: {allOf: [{capability: "action", amount: 1}]}}),
    ["id:common:dash", "cost:action"], "its id, and what it always costs");
  // A weapon attack of a creature with Extra Attack: its next attacks are paid from the pool its Action filled.
  const pay = capability => ({capability, amount: 1});
  const costs = (anyOf, restores) => actionTags({costs: {anyOf}, ...(restores ? {restores} : {})}).filter(tag => tag.startsWith("cost:"));
  assert.deepEqual(costs([[pay("extra-attack"), pay("charge")], [pay("action"), pay("charge")]], [{resourceId: "extra-attack", amount: 1}]),
    ["cost:action", "cost:charge"]);
  assert.deepEqual(costs([[pay("action")], [pay("bonus-action")]]), [], "a way of its own: neither is always paid");
});

test("a creature's rules are read once for all its Actions, and a new Forbid effect bars one at once", () => {
  let read = 0;
  const effects = [];
  const actor = creature({effects, items: [{type: "feature", get system() { read += 1; return {ruleElements: []}; }}]});
  // What V14's own preparation leaves out here: WildPathActor#prepareData does this after each one.
  invalidateRules();
  assert.equal(actor.forbiddingRule(spell("verbal")), null);
  const once = read;
  for ( const action of [strike, dash, spell("somatic")] ) assert.equal(actor.forbiddingRule(action), null);
  assert.equal(read, once, "its Items are not read again for each Action");
  effects.push(effect("Spell Taxed", [forbid({tagsAny: ["spell"]})]));
  invalidateRules();
  assert.equal(actor.forbiddingRule(spell("verbal"))?.name, "Spell Taxed");
  assert.equal(actor.forbiddingRule(strike), null);
});

test("Spell Taxed: an effect's Forbid bars its creature's spells, named after the effect; its other Actions go on", () => {
  const taxed = creature({effects: [effect("Spell Taxed", [forbid({tagsAny: ["spell"]})])]});
  assert.equal(taxed.forbiddingRule(spell("verbal"))?.name, "Spell Taxed");
  assert.equal(taxed.forbiddingRule(strike), null);
  assert.equal(creature().forbiddingRule(spell("verbal")), null, "nothing forbids a creature without the effect");
  const disabled = creature({effects: [{...effect("Spell Taxed", [forbid({tagsAny: ["spell"]})]), disabled: true}]});
  assert.equal(disabled.forbiddingRule(spell("verbal")), null, "a disabled effect forbids nothing");
});

test("a reach range tags range:reach, and range:reach-long past 5 feet, so a predicate can tell a 5-ft reach from a longer one", () => {
  const reach = (id, distance, rest={}) => ({id, tags: [], range: {type: "reach", ...(distance == null ? {} : {distance: {value: distance, unit: "ft"}})}, ...rest});
  const sword = reach("action:sword", 5, {attack: {type: "melee", statistic: "weapon"}});
  const glaive = reach("action:glaive", 10, {attack: {type: "melee", statistic: "weapon"}});
  const grapple = reach("common:grapple", 5, {check: {}});
  const bow = {id: "action:bow", tags: [], range: {type: "ranged", normal: {value: 80}}, attack: {type: "ranged", statistic: "weapon"}};
  const touchSpell = reach("action:inflict-wounds", 5, {tags: ["spell"], attack: {type: "melee", statistic: "spell"}});
  assert.deepEqual(actionTags(sword), ["attack", "attack:melee", "attack:weapon", "range:reach", "id:action:sword"]);
  assert.deepEqual(actionTags(glaive), ["attack", "attack:melee", "attack:weapon", "range:reach", "range:reach-long", "id:action:glaive"]);
  assert.deepEqual(actionTags(grapple), ["check", "range:reach", "id:common:grapple"], "no attack roll, still a reach");
  assert.deepEqual(actionTags(reach("action:claw", null)), ["range:reach", "id:action:claw"], "an unwritten reach is 5 ft");
  assert.deepEqual(actionTags({...reach("action:whip", null), range: {type: "reach", normal: {value: 10}}}),
    ["range:reach", "range:reach-long", "id:action:whip"], "read from normal when distance is unwritten, as the range check does");
  assert.deepEqual(actionTags(bow), ["attack", "attack:ranged", "attack:weapon", "id:action:bow"], "a ranged Action gets neither");
  // An area's barrier against short reaches but not spells (Antilife Shell's), or a Forbid of them (a homebrew Entangled).
  const shortReach = {all: [{tagsAny: ["range:reach"]}, {notTagsAny: ["range:reach-long", "spell"]}]};
  const entangled = creature({effects: [effect("Entangled", [forbid(shortReach)])]});
  assert.deepEqual([sword, grapple, glaive, bow, touchSpell].map(action => entangled.forbiddingRule(action)?.name ?? null),
    ["Entangled", "Entangled", null, null, null]);
});

test("Silenced forbids spells with a Verbal component only", () => {
  const silenced = creature({effects: [effect("Silenced", WILDPATH.CONDITIONS.silenced.ruleElements)]});
  assert.equal(silenced.forbiddingRule(spell("verbal", "somatic"))?.name, "Silenced", "named after the effect, not its rule's id label");
  assert.equal(silenced.forbiddingRule(spell("somatic", "material")), null);
  assert.equal(silenced.forbiddingRule(strike), null);
});

test("states forbid by rule: Gaseous Form attacks and spells, a transformation spells, untrained armor spells", () => {
  const gaseous = creature({statuses: ["gaseous"]});
  assert.equal(gaseous.forbiddingRule(strike)?.reason, "WILDPATH.REFUSAL.Gaseous");
  assert.ok(gaseous.forbiddingRule(spell("somatic")));
  assert.equal(gaseous.forbiddingRule(dash), null, "it can still Dash");

  const shaped = creature({effects: [{...effect("Wild Shape", []), flags: {wildpath: {transformation: {formRef: "Actor.bear"}}}}]});
  assert.equal(shaped.forbiddingRule(spell("verbal"))?.reason, "WILDPATH.REFUSAL.Transformed");
  assert.equal(shaped.forbiddingRule(strike), null);
  const potion = {id: "action:potion", tags: ["spell", "spell-effect"]};
  assert.equal(shaped.forbiddingRule(potion), null, "a potion's spell effect is no casting");
  assert.equal(shaped.forbiddingRule(srdItem("geas-damage").system.definition), null, "nor is damage a spell already cast deals");

  // Command's Flee: an Action or Bonus Action only to Dash or Disengage; what costs neither is free.
  const fleeing = creature({statuses: ["commanded-flee"]});
  const costing = (id, capability) => ({id, tags: [], costs: {allOf: capability ? [{capability, amount: 1}] : []}});
  assert.equal(fleeing.forbiddingRule(costing("action:strike", "action"))?.reason, "WILDPATH.REFUSAL.Flee");
  assert.equal(fleeing.forbiddingRule(costing("action:shove", "bonus-action"))?.reason, "WILDPATH.REFUSAL.Flee");
  assert.equal(fleeing.forbiddingRule(costing("common:dash", "action")), null);
  assert.equal(fleeing.forbiddingRule(costing("common:disengage", "bonus-action")), null);
  assert.equal(fleeing.forbiddingRule(costing("action:shield", "reaction")), null, "a Reaction is not its turn");
  // A monster's attack, paid with its Action or from the pool its Multiattack fills.
  const claw = {id: "action:claw", tags: [], costs: {anyOf: [[{capability: "multiattack", amount: 1}], [{capability: "action", amount: 1}]]}};
  const multiattack = {type: "action", system: {definition: {id: "action:multiattack", restores: [{resourceId: "multiattack", amount: 2}]}}};
  assert.equal(creature({statuses: ["commanded-flee"], items: [multiattack]}).forbiddingRule(claw)?.reason, "WILDPATH.REFUSAL.Flee");
  assert.equal(fleeing.forbiddingRule(claw), null, "a pool no Action of its fills is a way of its own");

  const plate = {id: "plate", name: "Plate Armor", type: "gear", system: {active: true, armor: "heavy", ruleElements: []}};
  const shield = {id: "shield", name: "Shield", type: "gear", system: {active: true, armor: "shield", ruleElements: []}};
  const untrained = creature({items: [plate], system: {training: {armor: ["light"]}}});
  assert.deepEqual([untrained.forbiddingRule(spell("verbal"))?.reason, untrained.forbiddingRule(spell("verbal"))?.name],
    ["WILDPATH.REFUSAL.ArmorCasting", "Plate Armor"], "named after the armor");
  assert.equal(untrained.forbiddingRule(potion), null, "a potion");
  assert.equal(creature({items: [plate], system: {training: {armor: ["heavy"]}}}).forbiddingRule(spell("verbal")), null, "trained");
  assert.equal(creature({items: [shield], system: {training: {armor: ["light"]}}}).forbiddingRule(spell("verbal")), null,
    "an untrained Shield doesn't stop casting");
});

/** What a creature taking a form reads of Foundry. */
const changingShape = t => setGlobals(t, {game: {i18n: {format: (key, data) => `${key}:${data.form}`}, scenes: []},
  foundry: {...globalThis.foundry, utils: {...globalThis.foundry.utils, setProperty: (object, path, value) => { object[path] = value; }}}});

test("Shapechange: a form that keeps spellcasting forbids no spell, and its creature's concentration ending ends the form", async t => {
  const {sustainedEffects, endConcentrationOnIncapacitation} = await import("../module/resolvers/foundry-multiplayer-runtime.mjs");
  changingShape(t);
  const druid = creature({system: {resources: {health: {temp: 0}}}, isToken: true, token: null, deleted: [], copied: [],
    async createEmbeddedDocuments(type, data) {
      if ( type === "Item" ) this.copied.push(...data.map(({name}) => name));
      const made = data.map((entry, index) => ({id: `${type}-${index}`, uuid: `Actor.caster.${type}.${index}`, disabled: false, ...entry}));
      if ( type === "ActiveEffect" ) this.effects.push(...made);
      return made;
    },
    async update(changes) { this.system.resources.health.temp = changes["system.resources.health.temp"]; },
    async deleteEmbeddedDocuments(type, ids) { this.deleted.push(...ids); }});
  const action = (name, summon) => ({type: "action", system: {definition: {summon}}, toObject: () => ({name, type: "action"})});
  const bear = {uuid: "Actor.bear", name: "Bear", img: "bear.webp", toObject: () => ({system: {}}), items: [action("Split", {replacesSource: true}), action("Bite")]};
  await druid.transform(bear, {temporaryHealth: 34, untilTemporaryHealthLost: false, concentrationRef: "token:caster-token",
    concentrationOrigin: "Actor.caster.Item.shapechange", keepsSpellcasting: true, duration: {value: 1, units: "hours"}});
  assert.deepEqual(druid.copied, ["Bite"], "never an Action that would replace its Token (Split)");
  const [form] = druid.effects;
  assert.deepEqual([form.flags.wildpath.transformation.keepsSpellcasting, form.flags.wildpath.transformation.temporaryHealthVanishes,
    form.flags.wildpath.transformation.untilTemporaryHealthLost, form.duration], [true, 34, undefined, {value: 1, units: "hours"}]);
  assert.equal(druid.system.resources.health.temp, 34);
  assert.equal(druid.forbiddingRule(spell("verbal")), null, "it keeps its spellcasting");
  form.flags.wildpath.transformation.keepsSpellcasting = false;
  invalidateRules();
  assert.equal(druid.forbiddingRule(spell("verbal"))?.reason, "WILDPATH.REFUSAL.Transformed", "a form without it can't cast");

  const scene = {id: "scene-a", tokens: [{id: "caster-token", uuid: "Scene.scene-a.Token.caster-token", actorLink: true,
    actorId: "caster", actor: druid, parent: null}]};
  scene.tokens[0].parent = scene;
  const world = {user: {id: "gm"}, users: {activeGM: {id: "gm"}}, actors: [druid], scenes: [scene]};
  assert.deepEqual(sustainedEffects(druid, world).map(({effect}) => effect.id), [form.id], "the form is what it concentrates on");
  assert.deepEqual(sustainedEffects(druid, {...world, scenes: []}).map(({effect}) => effect.id), [form.id], "still, once that Token is gone");
  await endConcentrationOnIncapacitation({system: {type: "stunned"}, parent: druid}, world);
  assert.deepEqual(druid.deleted, [form.id], "Incapacitated: its concentration and the form end");
});

test("Shapechange's end clears only the Temporary Hit Points its form gave, not a larger pool from another source", async t => {
  changingShape(t);
  const shapechanged = async temp => {
    const caster = creature({system: {resources: {health: {temp}}}, isToken: true, token: null,
      async createEmbeddedDocuments(type, data) {
        const made = data.map((entry, index) => ({id: `${type}-${index}`, ...entry}));
        if ( type === "ActiveEffect" ) this.effects.push(...made);
        return made;
      },
      async update(changes) { this.system.resources.health.temp = changes["system.resources.health.temp"]; }});
    await caster.transform({uuid: "Actor.wolf", name: "Wolf", items: [], toObject: () => ({system: {}})}, {temporaryHealth: 34, keepsSpellcasting: true});
    return caster;
  };
  const kept = await shapechanged(60);
  assert.equal(kept.effects[0].flags.wildpath.transformation.temporaryHealthVanishes, undefined, "the form gave none");
  await kept.deleteTransformationCopies(kept.effects[0].id, kept.effects[0]);
  assert.equal(kept.system.resources.health.temp, 60, "a larger pool from before the form stays");

  const given = await shapechanged(0);
  given.system.resources.health.temp = 10;
  await given.deleteTransformationCopies(given.effects[0].id, given.effects[0]);
  assert.equal(given.system.resources.health.temp, 0, "what is left of the form's vanishes");

  const gained = await shapechanged(0);
  gained.system.resources.health.temp = 50;
  await gained.deleteTransformationCopies(gained.effects[0].id, gained.effects[0]);
  assert.equal(gained.system.resources.health.temp, 50, "a larger pool gained in the form (False Life) stays");
});

test("a transformation's copied Items go as no ending, so an enchantment copied from the form runs no effect.ended on its creator", async () => {
  const deleted = [];
  const copy = {id: "copied-gem", flags: {wildpath: {transformedBy: "form"}}};
  const caster = creature({items: [copy, {id: "own", flags: {}}], effects: Object.assign([], {get: () => null}),
    system: {resources: {health: {temp: 0}}},
    async deleteEmbeddedDocuments(type, ids, options) { deleted.push([type, ids, options]); }});
  await caster.deleteTransformationCopies("form");
  assert.deepEqual(deleted, [["Item", ["copied-gem"], {wildpath: {ended: false, formEnded: true}}]]);
  // Last, once its Token has its own size back: a flyer falls as they go, and a resize would stop it on the way down.
  const order = [];
  globalThis.fromUuidSync = () => ({width: 0.5, height: 0.5, move: async () => order.push("resized")});
  await creature({items: [copy], effects: [], system: {resources: {health: {temp: 0}}},
    async deleteEmbeddedDocuments() { order.push("copies"); }})
    .deleteTransformationCopies("form", {flags: {wildpath: {transformation: {tokenSizes: [{uuid: "Token.a", width: 1, height: 1}]}}}});
  delete globalThis.fromUuidSync;
  assert.deepEqual(order, ["resized", "copies"]);
  // Another form follows, or the use is taken back: the form did not end, so it drops nobody it held in the air.
  await caster.deleteTransformationCopies("form", null, {ended: false});
  assert.equal(deleted[1][2].wildpath.formEnded, false);
});

test("a transformation's status (Wild Shape's) is on its effect, so its creature has it while the form lasts; none without one", async t => {
  changingShape(t);
  const shaped = async policy => {
    const druid = creature({system: {resources: {health: {temp: 0}}}, isToken: true, token: null,
      async createEmbeddedDocuments(type, data) {
        const made = data.map((entry, index) => ({id: `${type}-${index}`, ...entry}));
        if ( type === "ActiveEffect" ) this.effects.push(...made);
        return made;
      }});
    await druid.transform({uuid: "Actor.wolf", name: "Wolf", items: [], toObject: () => ({system: {}})}, policy);
    return druid.effects[0];
  };
  assert.deepEqual((await shaped({status: "wild-shape"})).statuses, ["wild-shape"]);
  assert.equal((await shaped({})).statuses, undefined, "Polymorph's form gives no status");
});

test("Allow: a kept feature lifts the Forbid it names for the Actions it matches (Beast Spells), and nothing else", () => {
  const allow = (lifts, actions) => ({schemaVersion: 1, id: "allow", type: "Allow", data: {lifts, actions}});
  assert.equal(evaluateRuleElement(allow("transformed", {tagsAny: ["spell"]})).ok, true);
  assert.equal(evaluateRuleElement(allow("", {tagsAny: ["spell"]})).ok, false, "no Forbid named");
  assert.equal(evaluateRuleElement(allow("transformed", null)).ok, false, "no predicate");
  const beastSpells = {id: "b", type: "feature", name: "Beast Spells", system: {active: true,
    ruleElements: [allow("transformed", {tagsAny: ["spell"], notTagsAny: ["component:costly-material"]})]}};
  const shaped = (statuses=[]) => creature({items: [beastSpells], statuses,
    effects: [{...effect("Wild Shape", []), id: "form", flags: {wildpath: {transformation: {formRef: "Actor.bear"}}}}]});
  assert.equal(shaped().forbiddingRule(spell("verbal", "somatic")), null, "it casts in its form");
  assert.equal(shaped().forbiddingRule(spell("material", "costly-material"))?.reason, "WILDPATH.REFUSAL.Transformed",
    "not a spell with a costly Material component");
  assert.equal(shaped(["gaseous"]).forbiddingRule(spell("verbal"))?.reason, "WILDPATH.REFUSAL.Gaseous", "another Forbid still bars it");
  const silenced = creature({items: [{...beastSpells, system: {...beastSpells.system,
    ruleElements: [allow("transformed", {tagsAny: ["spell"]})]}}], effects: [effect("Silenced", WILDPATH.CONDITIONS.silenced.ruleElements)]});
  assert.equal(silenced.forbiddingRule(spell("verbal"))?.name, "Silenced", "an Allow lifts only the Forbid it names");
  const lifted = creature({items: [{...beastSpells, system: {...beastSpells.system,
    ruleElements: [allow("condition.silenced.verbal", {tagsAny: ["cantrip"]})]}}], effects: [effect("Silenced", WILDPATH.CONDITIONS.silenced.ruleElements)]});
  assert.equal(lifted.forbiddingRule({id: "action:c", tags: ["spell", "cantrip", "component:verbal"]}), null, "any named Forbid");
  assert.ok(lifted.forbiddingRule(spell("verbal")), "only for the Actions it matches");
});

test("a Quickened spell this combat turn forbids spells of level 1+, not cantrips, until the next turn", t => {
  setGlobals(t, {game: {combat: {started: true, id: "c", round: 1, turn: 0}}});
  const leveled = {id: "action:fireball", tags: ["spell"], metadata: {spellLevel: 3}};
  const cantrip = {id: "action:fire-bolt", tags: ["spell"], metadata: {spellLevel: 0}};
  assert.deepEqual(actionTags(leveled), ["spell", "spell:leveled", "id:action:fireball"]);
  const quickened = creature({flags: {wildpath: {quickenedTurn: "c:1:0"}}});
  assert.equal(quickened.forbiddingRule(leveled)?.reason, "WILDPATH.REFUSAL.Quickened");
  assert.equal(quickened.forbiddingRule(cantrip), null);
  assert.equal(creature({flags: {wildpath: {quickenedTurn: "c:0:3"}}}).forbiddingRule(leveled), null, "an earlier turn's");
});

test("Unaffected: a feature's rule leaves its creature untouched by the spells it names or a school's, while the feature is on", () => {
  const unaffected = actions => ({schemaVersion: 1, id: "unaffected", type: "Unaffected", data: {actions}});
  assert.equal(evaluateRuleElement(unaffected({tagsAll: ["school:divination"]})).ok, true);
  assert.equal(evaluateRuleElement(unaffected(null)).ok, false, "no predicate");
  const feature = (actions, active=true) => ({id: "f", type: "feature", name: "Immunity", system: {active, ruleElements: [unaffected(actions)]}});
  const named = creature({items: [feature({tagsAny: ["spell:spell-a", "spell:spell-b"]})]});
  assert.equal(named.unaffectingRule({id: "action:a", tags: ["spell", "spell:spell-a"]})?.name, "Immunity");
  assert.equal(named.unaffectingRule({id: "action:c", tags: ["spell", "spell:spell-c"]}), null, "a spell it does not name");
  assert.equal(named.forbiddingRule({id: "action:a", tags: ["spell", "spell:spell-a"]}), null, "it bars nothing of its own");
  const school = feature({tagsAll: ["school:divination"]});
  assert.ok(creature({items: [school]}).unaffectingRule({id: "action:d", tags: ["spell", "school:divination"]}));
  assert.equal(creature({items: [school]}).unaffectingRule({id: "action:e", tags: ["spell", "school:evocation"]}), null);
  assert.equal(creature({items: [{...school, system: {...school.system, active: false}}]})
    .unaffectingRule({id: "action:d", tags: ["spell", "school:divination"]}), null, "suppressed: the feature toggled off");
});

test("Unaffected's reflect: {} or {formula, atLeast}, carried on the rule unaffectingRule finds; nothing else validates", () => {
  const rule = (reflect, type="Unaffected") => ({schemaVersion: 1, id: "carapace", type, data: {actions: {tagsAny: ["spell"]}, reflect}});
  for (const reflect of [{}, {formula: "1d6", atLeast: 6}]) assert.equal(evaluateRuleElement(rule(reflect)).ok, true, JSON.stringify(reflect));
  for (const reflect of [true, [], {formula: "1d6"}, {atLeast: 6}, {formula: "", atLeast: 6}, {formula: "1d6", atLeast: "6"}]) {
    assert.equal(evaluateRuleElement(rule(reflect)).ok, false, JSON.stringify(reflect));
  }
  assert.equal(evaluateRuleElement(rule({}, "Forbid")).ok, false, "only an Unaffected reflects");
  const carapace = creature({items: [{id: "f", type: "feature", name: "Reflective Carapace", system: {active: true,
    ruleElements: [rule({formula: "1d6", atLeast: 6})]}}]});
  assert.deepEqual(carapace.unaffectingRule({id: "action:a", tags: ["spell"]})?.reflect, {formula: "1d6", atLeast: 6});
  assert.equal(creature({items: [{id: "f", type: "feature", name: "Immunity", system: {active: true,
    ruleElements: [{schemaVersion: 1, id: "i", type: "Unaffected", data: {actions: {tagsAny: ["spell"]}}}]}}]})
    .unaffectingRule({id: "action:a", tags: ["spell"]}).reflect, undefined, "none without it");
});

test("actionFacts: a spell's cast level (its slot's, else its own) beside its tags, which an Unaffected may test", () => {
  const fireball = {id: "action:fireball", tags: ["spell"], metadata: {spellLevel: 3}};
  assert.deepEqual(actionFacts(fireball), {tags: actionTags(fireball), castLevel: 3}, "its own level");
  assert.equal(actionFacts(fireball, 7).castLevel, 7, "the level it is cast at");
  assert.equal(actionFacts({tags: ["spell"], metadata: {spellLevel: 0}}).castLevel, 0, "a cantrip's 0");
  assert.equal(actionFacts({tags: ["spell"], metadata: {spellLevel: 2, castLevel: 6}}).castLevel, 6, "a granted Action's bound slot");
  assert.equal(actionFacts({tags: ["spell"], metadata: {spellLevel: 2, castLevel: "{{spell-slot}}"}}).castLevel, 2, "unbound: its own");
  assert.equal(actionFacts({tags: ["spell"], metadata: {spellLevel: 2, castLevel: 6}}, 7).castLevel, 7, "the level it is cast at first");
  assert.equal(actionFacts({tags: ["magical"], metadata: {spellLevel: 3}}, 3).castLevel, null, "none for an Action that is no spell");
  // A creature untouched by spells of level 6 or lower (a Rakshasa's Limited Magic Immunity).
  const immune = creature({items: [{id: "f", type: "feature", name: "Limited Magic Immunity", system: {active: true, ruleElements: [
    {schemaVersion: 1, id: "immune", type: "Unaffected", data: {actions: {atMost: {path: "castLevel", value: 6}}}}]}}]});
  assert.equal(immune.unaffectingRule(fireball)?.name, "Limited Magic Immunity");
  assert.equal(immune.unaffectingRule(fireball, {castLevel: 7}), null, "cast with a 7th-level slot, it lands");
  assert.equal(immune.unaffectingRule({id: "action:claw", tags: [], attack: {type: "melee"}}), null, "nor an attack that is no spell");
});

test("Suppress: validated as Forbid is and collected as suppressions, read by nothing yet", async () => {
  const {collectRuleElementContributions} = await import("../module/helpers/rule-elements.mjs");
  const {ruleIssues} = await import("../module/helpers/rule-builder.mjs");
  const suppress = (actions, type="Suppress") => ({schemaVersion: 1, id: "antimagic.suppress", type, data: {actions}});
  const field = suppress({tagsAny: ["spell", "magical"]});
  assert.equal(evaluateRuleElement(field).ok, true);
  assert.equal(evaluateRuleElement(suppress(null)).ok, false, "no predicate");
  assert.equal(evaluateRuleElement(suppress({castsSpells: true})).ok, false, "an unknown predicate key");
  assert.equal(evaluateRuleElement(suppress({tagsAny: ["magical"]}, "suppress")).ok, true, "its lower-case alias");
  const {contributions} = collectRuleElementContributions({ruleElements: [field]});
  assert.deepEqual(contributions.suppressions.map(({id, actions}) => ({id, actions})),
    [{id: "antimagic.suppress", actions: {tagsAny: ["spell", "magical"]}}]);
  assert.deepEqual([contributions.forbids, contributions.unaffected], [[], []], "it is neither a Forbid nor an Unaffected");
  assert.deepEqual(ruleIssues([field]), [], "the sheet's check accepts it");
  assert.equal(ruleIssues([suppress(null)]).length, 1, "and flags one without a predicate");
  const held = creature({effects: [effect("Antimagic", [field])]});
  assert.equal(held.forbiddingRule(spell("verbal")), null, "it bars no Action");
  assert.equal(held.unaffectingRule(spell("verbal")), null, "and shields from none");
});

test("a built-in Forbid's reason uses only the data every refusal gives it: {name} the creature, {by} the rule's owner", async () => {
  const {readFile} = await import("node:fs/promises");
  const lang = JSON.parse(await readFile(new URL("../lang/en.json", import.meta.url), "utf8"));
  const source = await readFile(new URL("../module/documents/actor.mjs", import.meta.url), "utf8");
  const keys = [...source.matchAll(/reason: "WILDPATH\.REFUSAL\.(\w+)"/gu)].map(match => match[1]);
  assert.ok(keys.includes("ArmorCasting"));
  for ( const key of keys ) {
    const placeholders = [...lang.WILDPATH.REFUSAL[key].matchAll(/\{(\w+)\}/gu)].map(match => match[1]);
    assert.deepEqual(placeholders.filter(name => !["name", "by"].includes(name)), [], key);
  }
});

/** A creature that can rest: what it refills and reports is recorded; a barred rest records nothing. */
const rester = (options={}) => {
  const log = [];
  const actor = creature({system: {resources: {}, pools: []}, ...options});
  actor.updatePools = async (values, updates) => void log.push("refill");
  return {actor, log};
};
async function withGame(log, run) {
  const saved = [globalThis.game, globalThis.ui];
  globalThis.game = {i18n: {format: (key, data) => `${key}:${data.name}:${data.by}`},
    wildpath: {dying: {restHours: async (actor, hours) => void log.push(`hours:${hours}`)},
      automation: {report: async (event, {data}) => void log.push(`${event}:${data.restType}`)}}};
  globalThis.ui = {notifications: {warn: message => void log.push(`warn:${message}`)}};
  try { return await run(); } finally { [globalThis.game, globalThis.ui] = saved; }
}

test("a Forbid bars a rest by its tags: nothing happens and rest returns false; an allowed rest returns true", async () => {
  const insomnia = forbid({tagsAny: ["rest:longRest"]});
  const cursed = rester({effects: [effect("Insomnia", [insomnia])]});
  await withGame(cursed.log, async () => {
    assert.equal(await cursed.actor.rest("longRest"), false);
    assert.deepEqual(cursed.log, ["warn:WILDPATH.REFUSAL.Forbidden:Ana:Insomnia"], "no hours, refills or rest.completed");
    cursed.log.length = 0;
    assert.equal(await cursed.actor.rest("shortRest"), true, "rest:longRest bars only a Long Rest");
    assert.deepEqual(cursed.log, ["hours:1", "refill", "rest.completed:shortRest"]);
  });
  const imprisoned = rester({effects: [effect("Imprisonment", [forbid({})])]});
  await withGame(imprisoned.log, async () => {
    assert.equal(await imprisoned.actor.rest("shortRest"), false, "a blanket Forbid (Imprisonment's) bars every rest");
    assert.deepEqual(imprisoned.log, ["warn:WILDPATH.REFUSAL.Forbidden:Ana:Imprisonment"]);
  });
  const any = rester({effects: [effect("Exhausted", [forbid({tagsAny: ["rest"]})])]});
  await withGame(any.log, async () => assert.equal(await any.actor.rest("shortRest"), false, "rest bars both"));
  const free = rester();
  await withGame(free.log, async () => assert.equal(await free.actor.rest("longRest"), true));
  assert.deepEqual(free.log, ["hours:8", "refill", "rest.completed:longRest"]);
});

test("Winked Out from existing parts (wave D B12): a blanket Unaffected and Forbid and a movement cap of 0", () => {
  const winkedOut = creature({effects: [effect("Winked Out", [
    {schemaVersion: 1, id: "winked-out.unaffected", type: "Unaffected", data: {actions: {}}}, forbid({}),
    {schemaVersion: 1, id: "winked-out.still", type: "ResourceCap", data: {resources: ["movement"], maximum: 0}}])]});
  for ( const action of [dash, strike, spell("verbal")] ) {
    assert.equal(winkedOut.forbiddingRule(action)?.name, "Winked Out", `it cannot act: ${action.id}`);
    assert.equal(winkedOut.unaffectingRule(action)?.name, "Winked Out", `nor be affected: ${action.id}`);
  }
  assert.deepEqual(winkedOut.getResourceCaps(), {movement: 0}, "nor move");
  assert.deepEqual([winkedOut.resourceCapNames("movement"), winkedOut.resourceCapNames("action")], [["Winked Out"], []], "and what holds it is told by name");
  const slowest = creature({effects: [["Mud", 10], ["Net", 0], ["Vines", 0]].map(([name, maximum]) => effect(name, [
    {schemaVersion: 1, id: name, type: "ResourceCap", data: {resources: ["movement"], maximum}}]))});
  assert.deepEqual(slowest.resourceCapNames("movement"), ["Net", "Vines"], "only what holds it that low");
});

test("the SRD Antimagic Field's held effects (wave D AM1): spells, magic items' Actions and teleports barred, a magic weapon's attack not", async () => {
  const {readFile} = await import("node:fs/promises");
  const srd = JSON.parse(await readFile(new URL("../packs/_source/srd-items/antimagic-field-phbsplAntimagicF.json", import.meta.url), "utf8"));
  const [field, summons] = srd.system.definition.area.persistence.triggers.map(trigger => trigger.action);
  const inside = creature({effects: [effect("Antimagic", field.effects[0].ruleElements)]});
  const potion = {id: "action:potion", tags: ["magical"], costs: {allOf: [{capability: "action", amount: 1}]}};
  const blink = {id: "action:blink", tags: [], teleport: {distance: 40}};
  const flameTongue = {id: "action:flame-tongue", tags: ["magical"], attack: {type: "melee", statistic: "weapon"}};
  for ( const action of [spell("verbal"), potion, blink] ) assert.equal(inside.forbiddingRule(action)?.name, "Antimagic", action.id);
  for ( const action of [flameTongue, strike, dash] ) assert.equal(inside.forbiddingRule(action), null, `${action.id} is no Magic action`);
  for ( const action of [spell("verbal"), potion] ) assert.equal(inside.unaffectingRule(action)?.name, "Antimagic", `${action.id} can't affect it`);
  assert.equal(inside.unaffectingRule(flameTongue), null, "a magic weapon's attack still reaches it (its bonuses by hand)");
  assert.deepEqual(inside.suppressingRules().map(rule => rule.id), ["antimagic.suppress"]);
  // Another field's triggers (its identity tags only) reach a creature already in one: fields don't nullify each other.
  for ( const action of [field, summons] ) assert.equal(inside.unaffectingRule(action), null, action.id);
  const winked = creature({effects: [effect("Winked Out", summons.effects[0].ruleElements)]});
  assert.equal(winked.forbiddingRule(dash)?.name, "Winked Out");
  assert.equal(winked.unaffectingRule(strike)?.name, "Winked Out");
  assert.deepEqual(winked.getResourceCaps(), {movement: 0});
});

test("an Allow lifts a rest's Forbid as any other's, and a class level is barred by level-up", async () => {
  const held = {schemaVersion: 1, id: "held", type: "Forbid", data: {actions: {}}};
  const naps = {schemaVersion: 1, id: "naps", type: "Allow", data: {lifts: "held", actions: {tagsAny: ["rest:shortRest"]}}};
  const {actor, log} = rester({effects: [effect("Held", [held, naps])]});
  await withGame(log, async () => {
    assert.equal(await actor.rest("shortRest"), true, "lifted for a Short Rest");
    assert.equal(await actor.rest("longRest"), false, "not for a Long Rest");
    assert.equal(actor.forbidsActivity(["level-up"])?.name, "Held", "a blanket Forbid bars a class level too");
  });
  const frozen = creature({effects: [effect("Frozen", [forbid({tagsAny: ["level-up"]})])]});
  assert.equal(frozen.forbiddingRule({tags: ["level-up"]})?.name, "Frozen");
  assert.equal(frozen.forbiddingRule({tags: restTags("longRest")}), null, "level-up bars no rest");
  assert.equal(frozen.forbiddingRule(spell("verbal")), null, "nor an Action");
});

test("an Action's tags name each pool family it may refill (restore:<family>), and a Forbid on one bars it", () => {
  const fontOfMagic = {id: "action:regain-slot", tags: [], configuration: [{id: "slot", type: "option", options: [
    {id: "1", effects: [{type: "restore", resourceId: "spell-slot.1", amount: 1}]},
    {id: "2", effects: [{type: "restore", resourceId: "spell-slot.2", amount: 1}, {type: "decline"}]}]}]};
  assert.deepEqual(actionTags(fontOfMagic), ["id:action:regain-slot", "restore:spell-slot"], "one tag for the family, from its options");
  assert.deepEqual(actionTags({id: "action:second-wind", tags: [], restores: [{resourceId: "ki", amount: 1}]}),
    ["id:action:second-wind", "restore:ki"], "and from its own restores");
  const regainPoints = {id: "action:regain-points", tags: [], configuration: [{id: "slot", type: "resource",
    effects: [{type: "restore", resourceId: "font-of-magic", levelChoiceId: "slot"}], options: [{id: "1"}]}]};
  assert.deepEqual(actionTags(regainPoints), ["id:action:regain-points", "restore:font-of-magic"],
    "and from a restore on the choice itself (Regain Sorcery Points)");
  const copy = creature({effects: [effect("Simulacrum", [forbid({tagsAny: ["restore:spell-slot"]})])]});
  assert.equal(copy.forbiddingRule(fontOfMagic)?.name, "Simulacrum");
  assert.equal(copy.forbiddingRule({id: "action:ki", tags: [], restores: [{resourceId: "ki", amount: 1}]}), null, "another pool's restore");
  assert.equal(copy.forbiddingRule(spell("verbal")), null);
});
