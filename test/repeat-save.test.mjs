import {test} from "node:test";
import assert from "node:assert/strict";
import {repeatDamageDefinition, repeatSaveDefinition, repeatSaveGroups} from "../module/adapters/foundry-v14-automation-dispatcher.mjs";
import {validateActionDefinition} from "../module/helpers/action-definitions.mjs";
import {planStagedActionResolution, resumeStagedActionResolution} from "../module/resolvers/action-pipeline-resolver.mjs";
import {RESOLUTION_REQUEST_TYPES} from "../module/helpers/resolution-state.mjs";

const effect = (id, actionDefinitionId, sourceRef, repeatSave, extra={}) => ({id, name: "Hold Person", ...extra,
  flags: {wildpath: {conditionEffect: {sourceRef, metadata: {actionDefinitionId, ...(repeatSave ? {repeatSave} : {})}}}}});

test("the saves a creature repeats at a turn boundary: one per Action and source, ending all it let in", () => {
  const held = {timing: "turnEnd", ability: "wits", dc: 15};
  const groups = repeatSaveGroups([
    effect("paralyzed", "action:hold-person", "uuid:Actor.mage", held),
    effect("marker", "action:hold-person", "uuid:Actor.mage", held),
    effect("other-caster", "action:hold-person", "uuid:Actor.lich", {...held, dc: 18}),
    effect("start", "action:x", "uuid:Actor.mage", {...held, timing: "turnStart"}),
    effect("plain", "action:y", "uuid:Actor.mage", null),
    effect("off", "action:z", "uuid:Actor.mage", held, {disabled: true})], "turn.ended");
  assert.deepEqual(groups.map(group => [group.ability, group.dc, group.effectIds]),
    [["wits", 15, ["paralyzed", "marker"]], ["wits", 18, ["other-caster"]]]);
  assert.deepEqual(repeatSaveGroups([effect("start", "action:x", "s", {...held, timing: "turnStart"})], "turn.started")[0].effectIds, ["start"]);
  assert.deepEqual(repeatSaveGroups([effect("a", "b", "c", held)], "round.ended"), []);
  // What the repeated save is against: the conditions it would end.
  assert.deepEqual(repeatSaveGroups([effect("p", "action:sting", "s", held, {statuses: new Set(["poisoned"])}),
    effect("m", "action:sting", "s", held)], "turn.ended")[0].against, ["poisoned"]);
});

test("a save repeated as its creature takes damage (Dominate Person) answers damage.taken, tagged repeat:damaged", () => {
  const save = {ability: "wits", dc: 15, tags: ["spell"]};
  const effects = [effect("charmed", "action:dominate", "s", {...save, onDamage: true}),
    effect("laughing", "action:laughter", "s", {...save, timing: "turnEnd", onDamage: true}),
    effect("held", "action:hold", "s", {...save, timing: "turnEnd"})];
  assert.deepEqual(repeatSaveGroups(effects, "damage.taken").map(group => [group.effectIds, group.tags]),
    [[["charmed"], ["spell", "repeat:damaged"]], [["laughing"], ["spell", "repeat:damaged"]]]);
  assert.deepEqual(repeatSaveGroups(effects, "turn.ended").map(group => [group.effectIds, group.tags]),
    [[["laughing"], ["spell"]], [["held"], ["spell"]]], "a damage-only repeat waits for no turn");

  const dominate = {schemaVersion: 1, id: "action:dominate", label: "Dominate Person", costs: {allOf: []},
    targeting: {type: "single", required: true, count: 1}, save: {ability: "wits", dc: {value: 15}},
    effects: [{id: "effect-1", type: "condition", conditionId: "charmed", saveOutcomePolicy: "failure", repeatOnDamage: true}]};
  assert.equal(validateActionDefinition(dominate).ok, true);
  const plan = planStagedActionResolution({id: "resolution:dominate", actorSystem: {resources: {action: {value: 1, max: 1}}, pools: []},
    action: {id: dominate.id, type: "action", name: dominate.label, system: {definition: dominate}}, source: {actorId: "actor-source"},
    targets: [{id: "orc", actorId: "actor-orc", tokenId: "token-orc", disposition: "enemy"}]});
  const request = plan.state.pendingRequests[0];
  const done = resumeStagedActionResolution({state: plan.state, response: {resolutionId: plan.state.id, requestId: request.id,
    type: RESOLUTION_REQUEST_TYPES.ROLL, value: {requestId: request.payload.rollRequest.id, resolutionId: plan.state.id,
      type: request.payload.rollRequest.type, natural: 3, total: 3}}});
  assert.deepEqual(done.state.mutationPlans.find(entry => entry.type === "conditionEffect")?.metadata?.repeatSave,
    {onDamage: true, ability: "wits", dc: 15});
});

test("an effect whose save repeats keeps the save it was let in by: its ability and the DC it resolved to", () => {
  const hold = {schemaVersion: 1, id: "action:hold", label: "Hold Person", costs: {allOf: []}, tags: ["spell", "school:enchantment"],
    targeting: {type: "single", required: true, count: 1}, save: {ability: "wits", dc: {value: 14}},
    effects: [{id: "effect-1", type: "condition", conditionId: "paralyzed", saveOutcomePolicy: "failure", repeatSave: "turnEnd"}]};
  assert.equal(validateActionDefinition(hold).ok, true);
  assert.equal(validateActionDefinition({...hold, effects: [{...hold.effects[0], repeatSave: "never"}]}).ok, false);
  const plan = planStagedActionResolution({id: "resolution:hold", actorSystem: {resources: {action: {value: 1, max: 1}}, pools: []},
    action: {id: hold.id, type: "action", name: hold.label, system: {definition: hold}}, source: {actorId: "actor-source"},
    targets: [{id: "orc", actorId: "actor-orc", tokenId: "token-orc", disposition: "enemy"}]});
  const request = plan.state.pendingRequests[0];
  const done = resumeStagedActionResolution({state: plan.state, response: {resolutionId: plan.state.id, requestId: request.id,
    type: RESOLUTION_REQUEST_TYPES.ROLL, value: {requestId: request.payload.rollRequest.id, resolutionId: plan.state.id,
      type: request.payload.rollRequest.type, natural: 3, total: 3}}});
  const condition = done.state.mutationPlans.find(entry => entry.type === "conditionEffect");
  assert.deepEqual(condition?.metadata?.repeatSave, {timing: "turnEnd", ability: "wits", dc: 14, tags: ["spell", "school:enchantment"]},
    "its spell's tags too: the repeated save is still against a spell (Magic Resistance)");
  const [group] = repeatSaveGroups([{id: "p", name: "Hold Person", flags: {wildpath: {conditionEffect: {sourceRef: "s",
    metadata: {actionDefinitionId: hold.id, repeatSave: condition.metadata.repeatSave}}}}}], "turn.ended");
  assert.deepEqual(group.tags, ["spell", "school:enchantment"]);
});

test("a row's own repeated save (B12): an expression DC frozen on its user as it lands, kept beside an Action save", () => {
  const spellDC = {valueExpression: {type: "add", terms: [{type: "constant", value: 8}, {type: "proficiency-bonus"},
    {type: "spellcasting-modifier"}]}};
  const target = {id: "orc", actorId: "actor-orc", tokenId: "token-orc", disposition: "enemy"};
  const landed = (definition, extra={}, options={}) => {
    let state = planStagedActionResolution({id: `resolution:${definition.id}`, actorSystem: {resources: {action: {value: 1, max: 1}},
      pools: [], proficiencyBonus: 3, spellcasting: {modifier: 4}, ...extra}, action: {id: definition.id, type: "action",
      name: definition.label, system: {definition}}, source: {actorId: "actor-source"}, targets: [target], ...options}).state;
    while ( state.pendingRequests?.length ) {
      const request = state.pendingRequests[0];
      state = resumeStagedActionResolution({state, response: {resolutionId: state.id, requestId: request.id, type: request.type,
        value: {requestId: request.payload.rollRequest.id, resolutionId: state.id, type: request.payload.rollRequest.type, natural: 3, total: 3}}}).state;
    }
    return state.mutationPlans.filter(entry => entry.type === "conditionEffect").map(entry => entry.metadata.repeatSave);
  };

  // No Action save (a smite's marker): its own DC is the user's spell save DC, 8 + 3 + 4, stored as a number.
  const seared = {schemaVersion: 1, id: "action:seared", label: "Seared", costs: {allOf: []}, tags: ["spell"],
    targeting: {type: "single", required: true, count: 1},
    effects: [{id: "effect-1", type: "condition", conditionId: "frightened",
      metadata: {repeatSave: {timing: "turnStart", ability: "fortitude", dc: spellDC}}}]};
  assert.equal(validateActionDefinition(seared).ok, true);
  const [repeat] = landed(seared);
  assert.deepEqual(repeat, {timing: "turnStart", ability: "fortitude", dc: 15, tags: ["spell"]});
  // The dispatcher reads that number: nothing of its giver is read again when it repeats.
  const [group] = repeatSaveGroups([effect("seared", seared.id, "uuid:Actor.gone", repeat)], "turn.started");
  assert.deepEqual(repeatSaveDefinition(group).save, {ability: "fortitude", dc: {value: 15}});
  assert.deepEqual(landed(seared, {spellcasting: {modifier: 1}})[0].dc, 12, "worked out on this user's statistics");

  // A numeric own DC (the Robe of Eyes) is kept.
  const robe = {...seared, id: "action:robe", tags: [], effects: [{...seared.effects[0],
    metadata: {repeatSave: {timing: "turnEnd", ability: "fortitude", dc: 11}}}]};
  assert.deepEqual(landed(robe), [{timing: "turnEnd", ability: "fortitude", dc: 11}]);

  // Beside an Action save, per row: the row with its own save keeps it, the other takes the Action's.
  const both = {...seared, id: "action:both", save: {ability: "wits", dc: {value: 14}},
    effects: [{...seared.effects[0], saveOutcomePolicy: "failure"},
      {id: "effect-2", type: "condition", conditionId: "paralyzed", saveOutcomePolicy: "failure", repeatSave: "turnEnd"}]};
  assert.equal(validateActionDefinition(both).ok, true);
  assert.deepEqual(landed(both).map(entry => [entry.timing, entry.ability, entry.dc]),
    [["turnStart", "fortitude", 15], ["turnEnd", "wits", 14]]);
  // An own ability alone takes the Action's DC; an own expression beside the row's repeatSave timing is not dropped.
  const partial = {...both, id: "action:partial", effects: [{...both.effects[0], metadata: {repeatSave: {timing: "turnEnd", ability: "fortitude"}}},
    {...both.effects[1], metadata: {repeatSave: {dc: spellDC}}}]};
  assert.deepEqual(landed(partial).map(entry => [entry.timing, entry.ability, entry.dc]),
    [["turnEnd", "fortitude", 14], ["turnEnd", "wits", 15]]);
  // Two rows of one Action and source on one timing with saves of their own are two saves, each ending only its row;
  // rows sharing a save are still one.
  const [own, plain] = landed(partial);
  const groups = repeatSaveGroups([effect("a", partial.id, "s", own), effect("b", partial.id, "s", plain),
    effect("c", partial.id, "s", own)], "turn.ended");
  assert.deepEqual(groups.map(group => [group.ability, group.dc, group.effectIds]), [["fortitude", 14, ["a", "c"]], ["wits", 15, ["b"]]]);

  // Its creature's spell save DC bonus (the runtime's `effects.dcBonus`: Innate Sorcery) raises an own expression DC, as
  // it does the Action's own save DC, but not a fixed own DC.
  assert.equal(landed(seared, {}, {effects: {dcBonus: 2}})[0].dc, 17);
  assert.equal(landed(robe, {}, {effects: {dcBonus: 2}})[0].dc, 11);

  // Validation: a dc is a number or {valueExpression}.
  const withDC = dc => ({...seared, effects: [{...seared.effects[0], metadata: {repeatSave: {timing: "turnStart", ability: "fortitude", dc}}}]});
  for ( const dc of ["15", {value: 15}, true] ) {
    assert.deepEqual(validateActionDefinition(withDC(dc)).errors.map(entry => entry.path), ["effects.0.metadata.repeatSave.dc"], String(dc));
  }
  assert.deepEqual(validateActionDefinition(withDC({valueExpression: {type: "bogus"}})).errors.map(entry => entry.path),
    ["effects.0.metadata.repeatSave.dc.valueExpression"]);
});

test("a repeated save whose failure deals damage (repeatDamage): kept as it is applied, dealt only on a failed repeat", () => {
  const killer = {schemaVersion: 1, id: "action:killer", label: "Phantasmal Killer", costs: {allOf: []}, tags: ["spell"],
    targeting: {type: "single", required: true, count: 1}, save: {ability: "wits", dc: {value: 15}},
    damage: [{id: "damage-1", expression: {type: "dice", number: 4, faces: 10}, damageType: "psychic", saveOutcomePolicy: {success: "half", failure: "full"}}],
    effects: [{id: "effect-1", type: "effect", name: "Fears Manifested", ruleElements: [], saveOutcomePolicy: "failure", repeatSave: "turnEnd",
      repeatDamage: [{id: "damage-1", expression: {type: "dice", number: 4, faces: 10}, damageType: "psychic"}]}]};
  assert.equal(validateActionDefinition(killer).ok, true);
  const {repeatSave: _timing, ...unrepeated} = killer.effects[0];
  assert.deepEqual(validateActionDefinition({...killer, effects: [unrepeated]}).errors.map(entry => entry.path), ["effects.0.repeatDamage"],
    "repeatDamage needs a repeated save");
  assert.deepEqual(validateActionDefinition({...killer, effects: [{...unrepeated, repeatOnDamage: true}]}).errors.map(entry => entry.path),
    ["effects.0.repeatDamage"], "at a turn boundary: one its damage brought would bring itself again");
  const roll = (state, value) => {
    const request = state.pendingRequests[0];
    return resumeStagedActionResolution({state, response: {resolutionId: state.id, requestId: request.id, type: request.type,
      value: {requestId: request.payload.rollRequest.id, resolutionId: state.id, type: request.payload.rollRequest.type, ...value}}}).state;
  };
  const target = {id: "orc", actorId: "actor-orc", tokenId: "token-orc", disposition: "enemy"};
  const cast = planStagedActionResolution({id: "resolution:killer", actorSystem: {resources: {action: {value: 1, max: 1}}, pools: []},
    action: {id: killer.id, type: "action", name: killer.label, system: {definition: killer}}, source: {actorId: "actor-source"}, targets: [target]});
  let state = roll(cast.state, {natural: 3, total: 3});
  if ( state.pendingRequests.length ) state = roll(state, {total: 22});
  const applied = state.mutationPlans.find(entry => entry.type === "customEffect" || entry.type === "conditionEffect");
  assert.deepEqual(applied?.metadata?.repeatSave?.damage?.map(component => [component.id, component.expression, component.damageType]),
    [["damage-1", {type: "dice", number: 4, faces: 10}, "psychic"]], "the effect keeps what a failed repeat deals");

  const fears = {id: "fears", name: "Fears Manifested", flags: {wildpath: {conditionEffect: {sourceRef: "s",
    metadata: {actionDefinitionId: killer.id, repeatSave: {...applied.metadata.repeatSave, onDamage: true}}}}}};
  const [group] = repeatSaveGroups([fears], "turn.ended");
  // The save keeps its spell's tags (Magic Resistance); the damage, dealt after a failure as the saving creature's own
  // Action, has none, so that creature's own spell-damage rules (Empowered Evocation) don't add to what it takes.
  const save = repeatSaveDefinition(group);
  assert.equal(validateActionDefinition(save).ok, true);
  assert.deepEqual([save.tags, save.damage], [["spell"], undefined]);
  const damage = repeatDamageDefinition(group);
  assert.deepEqual(damage.metadata, {sourceless: true}, "never through its victim's own damage rules");
  assert.equal(validateActionDefinition(damage).ok, true);
  assert.deepEqual([damage.tags, damage.save, damage.damage.map(component => [component.id, component.saveOutcomePolicy])],
    [undefined, undefined, [["damage-1", undefined]]]);
  const plan = planStagedActionResolution({id: "resolution:repeat-damage", actorSystem: {resources: {}, pools: []},
    action: {id: damage.id, type: "action", name: damage.label, system: {definition: damage}}, source: {actorId: "actor-orc"}, targets: [target]});
  const dealt = roll(plan.state, {total: 18});
  assert.deepEqual(dealt.results.damageResolution.results.map(entry => [entry.target.id, entry.total]), [["orc", 18]], "a failure: the damage again");
  // A save its damage brought deals none: its damage would bring it again, and again on each failure.
  const [damaged] = repeatSaveGroups([fears], "damage.taken");
  assert.deepEqual([damaged.damage, repeatDamageDefinition(damaged)], [undefined, null]);
  // No damage of its own, none on the repeat (Hold Person).
  assert.equal(repeatDamageDefinition({...group, damage: undefined}), null);
});

test("Bardic Inspiration: a failed save may add the die, which can turn it into a success, and ends the effect", async () => {
  const save = {schemaVersion: 1, id: "action:trip", label: "Trip", costs: {allOf: []}, targeting: {type: "single", required: true, count: 1},
    save: {ability: "might", dc: {value: 12}}, effects: [{id: "effect-1", type: "condition", conditionId: "prone", saveOutcomePolicy: "failure"}]};
  const ending = {type: "conditionEffect", conditionId: "custom:inspired", levels: -1, action: "delete", target: {id: "orc", tokenId: "token-orc"}};
  const offer = {own: true, chooser: "target-controller", label: "x",
    options: [{value: "add:inspired", addDice: {number: 1, faces: 8}, label: "Add Inspired (d8)", payment: ending}]};
  let state = planStagedActionResolution({id: "resolution:inspired", actorSystem: {resources: {action: {value: 1, max: 1}}, pools: []},
    action: {id: save.id, type: "action", name: save.label, system: {definition: save}}, source: {actorId: "actor-source"},
    targets: [{id: "orc", actorId: "actor-orc", tokenId: "token-orc", disposition: "enemy"}],
    save: {inspirationByTarget: {"token-orc": offer}}}).state;
  const answer = value => {
    const request = state.pendingRequests[0];
    state = resumeStagedActionResolution({state, response: {resolutionId: state.id, requestId: request.id, type: request.type,
      value: typeof value === "function" ? value(request) : value}}).state;
    return request;
  };
  answer(request => ({requestId: request.payload.rollRequest.id, resolutionId: state.id, type: request.payload.rollRequest.type, natural: 8, total: 8}));
  const choice = answer("add:inspired");
  assert.equal(choice.type, "choice");
  const die = answer(request => ({requestId: request.payload.rollRequest.id, resolutionId: state.id, type: request.payload.rollRequest.type, total: 5}));
  assert.equal(die.payload.rollRequest.formula, "1d8");
  assert.equal(state.results.saveResolution.results[0].success, true, "8 + 5 = 13 against DC 12");
  assert.ok(state.mutationPlans.some(plan => (plan.type === "conditionEffect") && (plan.conditionId === "custom:inspired")), "the effect ends");
  assert.equal(state.mutationPlans.some(plan => plan.conditionId === "prone"), false, "and no Prone");
});

/** An area save (DC 13) of `ids`, answered in order: a number is a roll, a text is a choice. */
function areaSave(ids, save, answers) {
  const definition = {schemaVersion: 1, id: "action:blast", label: "Blast", costs: {allOf: []}, targeting: {type: "multiple", required: true, count: ids.length},
    save: {ability: "agility", dc: {value: 13}}};
  let state = planStagedActionResolution({id: "resolution:blast", actorSystem: {resources: {}, pools: []}, source: {actorId: "actor-source"}, save,
    action: {id: definition.id, type: "action", name: "Blast", system: {definition}},
    targets: ids.map(id => ({id, actorId: `actor-${id}`, tokenId: `token-${id}`, disposition: "enemy"}))}).state;
  for ( const value of answers ) {
    const request = state.pendingRequests[0];
    const roll = request.payload.rollRequest;
    assert.equal(request.type, (typeof value === "string") ? "choice" : "roll", `${value} answers ${request.id}`);
    state = resumeStagedActionResolution({state, response: {resolutionId: state.id, requestId: request.id, type: request.type,
      value: roll ? {requestId: roll.id, resolutionId: state.id, type: roll.type, natural: value, total: value} : value}}).state;
  }
  assert.deepEqual([state.errors, state.pendingRequests], [[], []]);
  const outcomes = Object.fromEntries(state.results.saveResolution.results.map(result => [result.target.id, [result.success, result.roll.total]]));
  return {state, outcomes};
}

test("a die added to one creature's save counts once, and is paid, while another is asked about Legendary Resistance", () => {
  const ending = {type: "conditionEffect", conditionId: "custom:inspired", levels: -1, action: "delete", target: {id: "hero", tokenId: "token-hero"}};
  const run = die => {
    const {state, outcomes} = areaSave(["hero", "dragon"], {
      inspirationByTarget: {"token-hero": {own: true, chooser: "target-controller", label: "x",
        options: [{value: "add", addDice: {number: 1, faces: 6}, label: "Add", payment: ending}]}},
      legendaryByTarget: {"token-dragon": {policy: "ask", plan: {ok: true, updates: {"system.pools.0.value": 2}, payments: []}, payerRef: "Actor.dragon"}}},
    [9, 3, "add", die, "use"]);
    return [...outcomes.hero, outcomes.dragon[0], state.mutationPlans.filter(plan => plan.conditionId === "custom:inspired").length];
  };
  assert.deepEqual(run(2), [false, 11, true, 1], "9 + 2 fails; the dragon succeeds instead");
  assert.deepEqual(run(5), [true, 14, true, 1], "9 + 5 succeeds, and its die is still spent");
});

test("a Diviner's one foretelling roll is offered for one creature only, also after a later question about another", () => {
  const holder = {holders: [{holderRef: "Actor.diviner", authority: {kind: "gm"}, dice: [{slot: 0, value: 20}, {slot: 1, value: 19}]}]};
  const reroll = {own: true, chooser: "target-controller", label: "x", options: [{value: "add", addFlat: 1, label: "Add 1"}]};
  const {outcomes} = areaSave(["orc", "elf"], {portentByTarget: {"token-orc": holder, "token-elf": holder},
    inspirationByTarget: {"token-elf": reroll}}, [5, 6, "use:0", "add"]);
  assert.deepEqual(outcomes, {orc: [true, 20], elf: [false, 7]});
});

test("an added die kept on a save that still fails (addDie.refundOnFail: Unfailing Inspiration) ends its effect only on a success", () => {
  const save = {schemaVersion: 1, id: "action:trip", label: "Trip", costs: {allOf: []}, targeting: {type: "single", required: true, count: 1},
    save: {ability: "might", dc: {value: 12}}};
  const ending = {type: "conditionEffect", conditionId: "custom:inspired", levels: -1, action: "delete", target: {id: "orc", tokenId: "token-orc"}};
  const run = (dieTotal, refundOnFail, legendary=false) => {
    const offer = {own: true, chooser: "target-controller", label: "x",
      options: [{value: "add:inspired", addDice: {number: 1, faces: 8}, label: "Add Inspired (d8)", payment: ending, refundOnFail}]};
    let state = planStagedActionResolution({id: "resolution:kept", actorSystem: {resources: {action: {value: 1, max: 1}}, pools: []},
      action: {id: save.id, type: "action", name: save.label, system: {definition: save}}, source: {actorId: "actor-source"},
      targets: [{id: "orc", actorId: "actor-orc", tokenId: "token-orc", disposition: "enemy"}],
      save: {inspirationByTarget: {"token-orc": offer}, ...(legendary ? {legendaryByTarget: {"token-orc": {policy: "always",
        plan: {legendary: true}, payerRef: {id: "orc"}}}} : {})}}).state;
    for ( const value of [8, "add:inspired", dieTotal] ) {
      const request = state.pendingRequests[0];
      state = resumeStagedActionResolution({state, response: {resolutionId: state.id, requestId: request.id, type: request.type,
        value: (typeof value === "string") ? value
          : {requestId: request.payload.rollRequest.id, resolutionId: state.id, type: request.payload.rollRequest.type, natural: value, total: value}}}).state;
    }
    return {success: state.results.saveResolution.results[0].success,
      ended: state.mutationPlans.some(plan => (plan.type === "conditionEffect") && (plan.conditionId === "custom:inspired"))};
  };
  assert.deepEqual(run(1, true), {success: false, ended: false}, "8 + 1 still fails: the die is kept");
  assert.deepEqual(run(5, true), {success: true, ended: true}, "8 + 5 succeeds: it is used up");
  assert.deepEqual(run(1, false), {success: false, ended: true}, "without it a failure spends it too");
  assert.deepEqual(run(1, true, true), {success: true, ended: false},
    "8 + 1 still fails and Legendary Resistance succeeds instead: the roll with the die failed, so it is kept");
});

test("Tactical Mind (a test offer): a failed check may add 1d10 from Second Wind, spent only when the check then succeeds", async () => {
  const {withTestOffers} = await import("../module/resolvers/foundry-multiplayer-runtime.mjs");
  const fighter = level => ({pools: [{id: "second-wind", value: 2, max: 2}], classes: [{id: "fighter", level}], resources: {}});
  const tactical = {id: "tm", name: "Tactical Mind", system: {active: true}, flags: {wildpath: {testOffer: {tests: ["check"], refundOnFail: true,
    pool: "second-wind", faces: {type: "constant", value: 10}}}}};
  const roller = {uuid: "Actor.fighter", name: "Fighter", items: [tactical]};
  assert.equal(withTestOffers(null, {...roller, items: []}, fighter(1), null, "check"), null, "only with the feature");
  assert.equal(withTestOffers(null, roller, {...fighter(2), pools: [{id: "second-wind", value: 0, max: 2}]}, null, "check"), null, "a use left");
  const offer = withTestOffers(null, roller, fighter(2), null, "check");
  assert.deepEqual([offer.options[0].addDice, offer.options[0].refundOnFail, offer.rollerName], [{number: 1, faces: 10}, true, "Fighter"],
    "its roller named for the question with the roll's numbers");
  const definition = {schemaVersion: 1, id: "action:climb", label: "Climb", costs: {allOf: []}, targeting: {type: "self"},
    check: {skill: "athletics", ability: "might", dc: {value: 15}}};
  const run = die => {
    let state = planStagedActionResolution({id: `resolution:tactical-${die}`, actorSystem: fighter(2),
      action: {id: definition.id, type: "action", name: definition.label, system: {definition}}, source: {actorId: "actor-fighter"},
      check: {modifier: 2, inspiration: offer}}).state;
    const answer = value => {
      const request = state.pendingRequests[0];
      state = resumeStagedActionResolution({state, response: {resolutionId: state.id, requestId: request.id, type: request.type,
        value: typeof value === "function" ? value(request) : value}}).state;
    };
    answer(request => ({requestId: request.payload.rollRequest.id, resolutionId: state.id, type: request.payload.rollRequest.type, die: 8}));
    answer(offer.options[0].value);
    answer(request => ({requestId: request.payload.rollRequest.id, resolutionId: state.id, type: request.payload.rollRequest.type, total: die}));
    return state;
  };
  const succeeded = run(6);
  assert.equal(succeeded.results.checkResolution.success, true, "10 + 6 = 16 against DC 15");
  assert.ok(succeeded.mutationPlans.some(plan => (plan.type === "resourcePayment") && (plan.payerRef === "Actor.fighter")), "the use is spent");
  const failed = run(2);
  assert.equal(failed.results.checkResolution.success, false, "10 + 2 = 12");
  assert.equal(failed.mutationPlans.some(plan => plan.payerRef === "Actor.fighter"), false, "the use is kept");
});

test("an any-result test offer (Ambush, Q101 (e)) is asked on a check that succeeded; a failure's offer is not", async () => {
  const {withTestOffers} = await import("../module/resolvers/foundry-multiplayer-runtime.mjs");
  const system = {pools: [{id: "superiority", value: 4, max: 4}], resources: {}};
  const item = anyResult => ({id: "ambush", name: "Ambush", system: {active: true}, flags: {wildpath: {testOffer: {tests: ["check"],
    pool: "superiority", faces: {type: "constant", value: 8}, ...(anyResult ? {anyResult: true} : {})}}}});
  const definition = {schemaVersion: 1, id: "action:sneak", label: "Sneak", costs: {allOf: []}, targeting: {type: "self"},
    check: {skill: "stealth", ability: "agility", dc: {value: 10}}};
  const pending = anyResult => {
    const offer = withTestOffers(null, {uuid: "Actor.fighter", name: "Fighter", items: [item(anyResult)]}, system, null, "check");
    let state = planStagedActionResolution({id: `resolution:ambush-${anyResult}`, actorSystem: system,
      action: {id: definition.id, type: "action", name: definition.label, system: {definition}}, source: {actorId: "actor-fighter"},
      check: {modifier: 2, inspiration: offer}}).state;
    const request = state.pendingRequests[0];
    state = resumeStagedActionResolution({state, response: {resolutionId: state.id, requestId: request.id, type: request.type,
      value: {requestId: request.payload.rollRequest.id, resolutionId: state.id, type: request.payload.rollRequest.type, die: 15}}}).state;
    return state.pendingRequests[0] ?? null;
  };
  assert.deepEqual(pending(true)?.payload.options.map(option => option.value), ["test-offer:ambush", "keep"], "17 against DC 10, still asked");
  assert.equal(pending(false), null, "without anyResult only a failure asks");
});

test("Fanatical Focus (a test offer): a failed save rerolled with its Rage Damage bonus, only while raging and with its one use", async () => {
  const {withTestOffers} = await import("../module/resolvers/foundry-multiplayer-runtime.mjs");
  const {convertItem} = await import("../scripts/content/dnd5e-to-wildpath.mjs");
  const [focus] = convertItem({_id: "fanaticalfocus00", name: "Fanatical Focus", type: "feat", effects: [], system: {
    source: {license: "CC-BY-4.0", rules: "2024", book: ""}, identifier: "fanatical-focus", activities: {}, description: {value: ""}}},
  {scales: {"barbarian.rage-damage": {1: 2, 9: 3, 16: 4}}}).items;
  const system = value => ({classes: [{id: "barbarian", level: 9}], resources: {}, pools: [{id: "fanatical-focus", value, max: 1}]});
  const roller = statuses => ({uuid: "Actor.barb", name: "Barbarian", statuses: new Set(statuses),
    items: [{id: focus._id, name: focus.name, flags: focus.flags, system: focus.system}]});
  const offer = withTestOffers(null, roller(["raging"]), system(1), null, "save");
  assert.deepEqual(offer.options.map(option => [option.value, option.bonus, option.plan?.ok]), [[`test-offer:${focus._id}`, 3, true]],
    "its Rage Damage at barbarian 9");
  assert.equal(withTestOffers(null, roller([]), system(1), null, "save"), null, "not raging");
  assert.equal(withTestOffers(null, roller(["raging"]), system(0), null, "save"), null, "used this Rage");
  assert.equal(withTestOffers(null, roller(["raging"]), system(1), null, "check"), null, "saves only");
});

test("a test offer its bearer gives (`givenStatus`: Pact of the Talisman, Q34): its wearer's, paid by its warlock, its warlock's until given", async () => {
  const {withTestOffers} = await import("../module/resolvers/foundry-multiplayer-runtime.mjs");
  const pact = {id: "pact", name: "Pact of the Talisman", system: {active: true}, flags: {wildpath: {testOffer: {tests: ["check"],
    givenStatus: "talisman", heldUntilGiven: true, pool: "pact-of-the-talisman", faces: {type: "constant", value: 4}}}}};
  const pools = value => ({resources: {}, pools: [{id: "pact-of-the-talisman", value, max: 2}]});
  const creature = (id, {items=[], effects=[], system=pools(0)}={}) => ({id, uuid: `Actor.${id}`, documentName: "Actor", name: id, items, effects, system,
    toObject: () => ({system: structuredClone(system)})});
  const talisman = from => ({id: `talisman-${from}`, name: "Talisman", statuses: new Set(["talisman"]),
    flags: {wildpath: {conditionEffect: {conditionId: "talisman", sourceRef: `actor:${from}`}}}});
  const warlock = creature("warlock", {items: [pact], system: pools(2)});
  const rival = creature("rival", {items: [pact], system: pools(2)});
  const ally = creature("ally", {effects: [talisman("warlock")]});
  const world = (...actors) => ({actors, scenes: []});
  const offerOf = (roller, game, test="check") => {
    const registered = [];
    const offer = withTestOffers(null, roller, roller.system, game, test, {chooser: "target-controller", register: payer => registered.push(payer.id)});
    return {registered, options: (offer?.options ?? []).map(option => [option.value, option.payerRef, option.addDice?.faces, option.plan?.ok,
      option.authority ?? null])};
  };

  // Its wearer, deciding itself; its warlock pays and is committed on.
  let game = world(warlock, rival, ally);
  assert.deepEqual(offerOf(ally, game), {registered: ["warlock"], options: [["given-offer:Actor.warlock:pact", "Actor.warlock", 4, true, null]]});
  assert.deepEqual(offerOf(ally, game, "save").options, [], "Pact answers checks only");
  assert.deepEqual(offerOf(warlock, game).options, [], "its warlock gave it away");
  // Its warlock's own while no one else wears it (Q100 (a) default), or when it wears it again; never twice.
  game = world(warlock, rival, creature("ally"));
  assert.deepEqual(offerOf(warlock, game), {registered: [], options: [["test-offer:pact", "Actor.warlock", 4, true, null]]});
  const wearing = creature("warlock", {items: [pact], system: pools(2), effects: [talisman("warlock")]});
  game = world(wearing, rival, creature("ally"));
  assert.deepEqual(offerOf(wearing, game).options, [["test-offer:pact", "Actor.warlock", 4, true, null]]);
  // Another warlock's talisman is paid by that warlock; none with its uses spent.
  const rivals = creature("ally", {effects: [talisman("rival")]});
  game = world(warlock, rival, rivals);
  assert.deepEqual(offerOf(rivals, game), {registered: ["rival"], options: [["given-offer:Actor.rival:pact", "Actor.rival", 4, true, null]]});
  game = world(warlock, creature("rival", {items: [pact], system: pools(0)}), rivals);
  assert.deepEqual(offerOf(rivals, game).options, [], "its warlock's uses are spent");
  game = world(warlock, rival, creature("ally", {effects: [{...talisman("warlock"), disabled: true}]}));
  assert.deepEqual(offerOf(game.actors[2], game).options, [], "a disabled talisman gives nothing");
  // Given from a Token since deleted (the warlock's Scene left behind): its giver is the giving Action's owner (Q100 (b)).
  const previous = globalThis.fromUuidSync;
  globalThis.fromUuidSync = uuid => ((uuid === "Actor.warlock.Item.give") ? {documentName: "Item", parent: warlock} : null);
  try {
    const away = {...talisman("warlock"), flags: {wildpath: {conditionEffect: {conditionId: "talisman", sourceRef: "token:gone.warlock-token",
      originRef: "uuid:Actor.warlock.Item.give"}}}};
    game = world(warlock, rival, creature("ally", {effects: [away]}));
    assert.deepEqual(offerOf(game.actors[2], game).options.map(([value]) => value), ["given-offer:Actor.warlock:pact"]);
    assert.deepEqual(offerOf(warlock, game).options, [], "its warlock still gave it away");
  } finally { globalThis.fromUuidSync = previous; }
  // Without `heldUntilGiven` (a bond) its bearer has it only while it has one from itself, beside another's from it.
  const bond = {...pact, flags: {wildpath: {testOffer: {...pact.flags.wildpath.testOffer, heldUntilGiven: undefined}}}};
  const bonder = creature("warlock", {items: [bond], system: pools(2)});
  assert.deepEqual(offerOf(bonder, world(bonder, creature("ally"))).options, [], "none given, none its own");
  const bonded = creature("warlock", {items: [bond], system: pools(2), effects: [talisman("warlock")]});
  assert.deepEqual(offerOf(bonded, world(bonded, ally)).options.map(([value]) => value), ["test-offer:pact"], "its own and an ally's");

  // Taken, the warlock's use is what the check spends.
  game = world(warlock, rival, ally);
  const offer = withTestOffers(null, ally, ally.system, game, "check", {chooser: "source-controller"});
  const definition = {schemaVersion: 1, id: "action:climb", label: "Climb", costs: {allOf: []}, targeting: {type: "self"},
    check: {skill: "athletics", ability: "might", dc: {value: 15}}};
  let state = planStagedActionResolution({id: "resolution:talisman", actorSystem: ally.system,
    action: {id: definition.id, type: "action", name: definition.label, system: {definition}}, source: {actorId: "ally"},
    check: {modifier: 2, inspiration: offer}}).state;
  const answer = value => {
    const request = state.pendingRequests[0];
    state = resumeStagedActionResolution({state, response: {resolutionId: state.id, requestId: request.id, type: request.type,
      value: typeof value === "function" ? value(request) : value}}).state;
  };
  answer(request => ({requestId: request.payload.rollRequest.id, resolutionId: state.id, type: request.payload.rollRequest.type, die: 10}));
  answer(offer.options[0].value);
  answer(request => ({requestId: request.payload.rollRequest.id, resolutionId: state.id, type: request.payload.rollRequest.type, total: 3}));
  assert.equal(state.results.checkResolution.success, true, "12 + 3 = 15 against DC 15");
  assert.deepEqual(state.mutationPlans.filter(plan => (plan.type === "resourcePayment") && plan.payerRef).map(plan => plan.payerRef), ["Actor.warlock"]);
});

test("test offers (SRD): Peerless Skill's Bardic Inspiration die on a check or attack, Dark One's Own Luck's d10 on a check or save", async () => {
  const fs = await import("node:fs");
  const {withTestOffers} = await import("../module/resolvers/foundry-multiplayer-runtime.mjs");
  const feature = file => {
    const item = JSON.parse(fs.readFileSync(`packs/_source/srd-items/${file}.json`, "utf8"));
    return {id: item._id, name: item.name, flags: item.flags, system: item.system};
  };
  const system = {classes: [{id: "bard", level: 10}], resources: {},
    pools: [{id: "bardic-inspiration", value: 1, max: 4}, {id: "dark-one-s-own-luck", value: 0, max: 2}]};
  const roller = {uuid: "Actor.hero", name: "Hero", items: [feature("peerless-skill-phbbrdPeerlessSk"), feature("dark-one-s-own-luck-phbwlkDarkOnesOw")]};
  const offer = withTestOffers(null, roller, system, null, "attack");
  assert.deepEqual(offer.options.map(option => [option.addDice.faces, option.refundOnFail]), [[10, true]], "a d10 at bard 10; no luck left");
  assert.equal(withTestOffers(null, roller, system, null, "save"), null, "Peerless Skill is no save's");
  const lucky = withTestOffers(null, roller, {...system, pools: [{id: "dark-one-s-own-luck", value: 1, max: 2}]}, null, "save");
  assert.deepEqual(lucky.options.map(option => option.addDice.faces), [10]);
});

test("zeroHpFor (SRD Relentless Rage): while raging, DC 10 + 5 a use spent, 2x its barbarian level, a use paid", async () => {
  const fs = await import("node:fs");
  const {zeroHpFor} = await import("../module/resolvers/foundry-multiplayer-runtime.mjs");
  const item = JSON.parse(fs.readFileSync("packs/_source/srd-items/relentless-rage-phbbrbRelentless.json", "utf8"));
  const barbarian = (statuses, value) => ({uuid: "Actor.barb", statuses: new Set(statuses),
    items: [{id: item._id, name: item.name, system: item.system}]});
  const system = value => ({classes: [{id: "barbarian", level: 11}], resources: {}, pools: [{id: "relentless-rage", value, max: 20}]});
  assert.equal(zeroHpFor(barbarian([], 20), system(20)), null, "not raging");
  const first = zeroHpFor(barbarian(["raging"]), system(20));
  assert.deepEqual([first.mode, first.dc, first.hitPoints, first.payment.payerRef], ["save", 10, 22, "Actor.barb"]);
  assert.equal(zeroHpFor(barbarian(["raging"]), system(18)).dc, 20, "two uses spent");
  assert.equal(first.naturalMinimum, undefined);
  // A d20 floor on its saves (Trance of Order) rides its save too.
  const tranced = {...barbarian(["raging"]), getStatistic: () => ({totalModifier: 2}), getRollOutcomes: domains => (domains.includes("save")
    ? [{outcome: "minimum-natural", threshold: 10}] : [])};
  assert.equal(zeroHpFor(tranced, system(20)).naturalMinimum, 10);
});

test("Stroke of Luck (SRD): a missed attack becomes a natural 20, a critical hit, for its use", async () => {
  const fs = await import("node:fs");
  const {withTestOffers} = await import("../module/resolvers/foundry-multiplayer-runtime.mjs");
  const item = JSON.parse(fs.readFileSync("packs/_source/srd-items/stroke-of-luck-phbrgeStrokeOfLu.json", "utf8"));
  const system = {resources: {}, pools: [{id: "stroke-of-luck", value: 1, max: 1}]};
  const offer = withTestOffers(null, {uuid: "Actor.rogue", name: "Rogue", items: [{id: item._id, name: item.name, flags: item.flags,
    system: item.system}]}, system, null, "attack");
  assert.equal(offer.options[0].setNatural, 20);
  const definition = {schemaVersion: 1, id: "action:stab", label: "Stab", costs: {allOf: []}, targeting: {type: "single", required: true, count: 1},
    attack: {type: "melee", statistic: "weapon", defenseKey: "ac"}};
  let state = planStagedActionResolution({id: "resolution:luck", actorSystem: system, action: {id: definition.id, type: "action",
    name: definition.label, system: {definition}}, source: {actorId: "actor-rogue"},
    targeting: {required: true, candidates: [{id: "orc", target: {id: "orc", actorId: "actor-orc", tokenId: "token-orc", disposition: "enemy",
      defenses: {ac: {value: 15}}}, actor: {id: "actor-orc"}, disposition: "enemy", kind: "creature"}]},
    attack: {modifierTotal: 2, inspiration: offer}}).state;
  const answer = value => {
    const request = state.pendingRequests[0];
    state = resumeStagedActionResolution({state, response: {resolutionId: state.id, requestId: request.id, type: request.type,
      value: typeof value === "function" ? value(request) : value}}).state;
  };
  answer(request => ({requestId: request.payload.rollRequest.id, resolutionId: state.id, type: request.payload.rollRequest.type, die: 3}));
  answer(offer.options[0].value);
  assert.equal(state.results.attackResolution.hits[0]?.outcome, "criticalHit", JSON.stringify(state.errors ?? []).slice(0, 300));
  assert.ok(state.mutationPlans.some(plan => (plan.type === "resourcePayment") && (plan.payerRef === "Actor.rogue")), "its use is spent");
});

test("Countercharm: an ally's reroll of a failed save rolls with Advantage, and that ally pays", () => {
  const charm = {schemaVersion: 1, id: "action:charm", label: "Charm", costs: {allOf: []}, targeting: {type: "single", required: true, count: 1},
    save: {ability: "wits", dc: {value: 13}}, effects: [{id: "effect-1", type: "condition", conditionId: "charmed", saveOutcomePolicy: "failure"}]};
  const plan = {ok: true, updates: {"system.resources.reaction.value": 0}, payments: []};
  const offer = {own: true, chooser: "target-controller", label: "x",
    options: [{value: "ally-offer:Actor.bard:cc", payerRef: "Actor.bard", plan, rollMode: "advantage", label: "Bard's Countercharm"}]};
  let state = planStagedActionResolution({id: "resolution:charm", actorSystem: {resources: {action: {value: 1, max: 1}}, pools: []},
    action: {id: charm.id, type: "action", name: charm.label, system: {definition: charm}}, source: {actorId: "actor-source"},
    targets: [{id: "fighter", actorId: "actor-fighter", tokenId: "token-fighter", disposition: "enemy"}],
    save: {inspirationByTarget: {"token-fighter": offer}}}).state;
  const answer = value => {
    const request = state.pendingRequests[0];
    state = resumeStagedActionResolution({state, response: {resolutionId: state.id, requestId: request.id, type: request.type,
      value: typeof value === "function" ? value(request) : value}}).state;
    return request;
  };
  answer(request => ({requestId: request.payload.rollRequest.id, resolutionId: state.id, type: request.payload.rollRequest.type, natural: 4, total: 4}));
  answer("ally-offer:Actor.bard:cc");
  const reroll = answer(request => ({requestId: request.payload.rollRequest.id, resolutionId: state.id, type: request.payload.rollRequest.type,
    natural: 15, total: 15}));
  assert.equal(reroll.payload.rollRequest.rollMode, "advantage");
  assert.equal(state.results.saveResolution.results[0].success, true, "15 against DC 13");
  assert.ok(state.mutationPlans.some(entry => (entry.type === "resourcePayment") && (entry.payerRef === "Actor.bard")), "the bard pays");
  assert.equal(state.mutationPlans.some(entry => entry.conditionId === "charmed"), false);
});

test("beside a monster offer, an ally's Countercharm is asked only when the save failed", () => {
  const charm = {schemaVersion: 1, id: "action:charm", label: "Charm", costs: {allOf: []}, targeting: {type: "single", required: true, count: 1},
    save: {ability: "wits", dc: {value: 13}}, effects: [{id: "effect-1", type: "condition", conditionId: "charmed", saveOutcomePolicy: "failure"}]};
  const plan = {ok: true, updates: {}, payments: []};
  const bard = {kind: "specific", userIds: ["player-b"]};
  const offer = {own: false, chooser: "gm", label: "x", options: [
    {value: "spend:Actor.pc", payerRef: "Actor.pc", plan, label: "A player's Heroic Inspiration"},
    {value: "ally-offer:Actor.bard:cc", payerRef: "Actor.bard", plan, rollMode: "advantage", label: "Bard's Countercharm", authority: bard,
      failedOnly: true, offerLabel: "Ogre's save failed. Reroll it?"}]};
  const run = natural => {
    let state = planStagedActionResolution({id: `resolution:charm-monster-${natural}`, actorSystem: {resources: {action: {value: 1, max: 1}}, pools: []},
      action: {id: charm.id, type: "action", name: charm.label, system: {definition: charm}}, source: {actorId: "actor-source"},
      targets: [{id: "ogre", actorId: "actor-ogre", tokenId: "token-ogre", disposition: "friendly"}],
      save: {inspirationByTarget: {"token-ogre": offer}}}).state;
    const asked = [];
    const answer = value => {
      const request = state.pendingRequests[0];
      asked.push(request);
      state = resumeStagedActionResolution({state, response: {resolutionId: state.id, requestId: request.id, type: request.type,
        value: typeof value === "function" ? value(request) : value}}).state;
    };
    answer(request => ({requestId: request.payload.rollRequest.id, resolutionId: state.id, type: request.payload.rollRequest.type, natural, total: natural}));
    answer("keep");
    return {state, asked};
  };
  const saved = run(18);
  assert.deepEqual(saved.asked[1].payload.options.map(option => option.value), ["spend:Actor.pc", "keep"], "a success: the GM's question only");
  assert.equal(saved.state.pendingRequests.length, 0);
  const failed = run(4);
  assert.equal(failed.state.pendingRequests[0]?.payload?.options?.[0]?.value, "ally-offer:Actor.bard:cc", "a failure: then the bard's player");
  assert.deepEqual(failed.state.pendingRequests[0].authority, bard);
  assert.equal(failed.state.pendingRequests[0].payload.label, "Ogre's save failed. Reroll it?", "in its own words");
  assert.equal(failed.asked[1].payload.label, "x", "the GM's question keeps the monster offer's");
});

test("a foe's offer on saves: asked on a rolled success only, never an automatic one, and its bearer pays once in the stage", () => {
  const blast = {schemaVersion: 1, id: "action:blast", label: "Blast", costs: {allOf: []}, targeting: {type: "multiple", required: true, count: 2},
    save: {ability: "agility", dc: {value: 13}}};
  const plan = {ok: true, updates: {"system.pools.0.value": 0}, payments: []};
  const fate = {value: "foe-offer:Actor.seer:fate", payerRef: "Actor.seer", plan, name: "Boon of Fate", authority: {kind: "specific", userIds: ["player-b"]},
    succeededOnly: true, addDice: {number: 2, faces: 4, subtract: true}, offerLabel: "Its save succeeded. Change the result?", label: "Subtract 2d4"};
  // The same bearer's option paid from elsewhere (its Heroic Inspiration) is still asked after its pool is spent.
  const other = {...fate, value: "foe-offer:Actor.seer:hi", plan: {ok: true, updates: {"system.resources.inspiration.value": 0}, payments: []}};
  const offer = {own: true, chooser: "target-controller", label: "x", options: [fate, other]};
  const run = (id, outcomesByTarget=null, offered=offer) => {
    let state = planStagedActionResolution({id, actorSystem: {resources: {action: {value: 1, max: 1}}, pools: []},
      action: {id: blast.id, type: "action", name: blast.label, system: {definition: blast}}, source: {actorId: "actor-source"},
      targets: ["orc", "goblin"].map(name => ({id: name, actorId: `actor-${name}`, tokenId: `token-${name}`, disposition: "enemy"})),
      save: {inspirationByTarget: {"token-orc": offered, "token-goblin": offered}, ...(outcomesByTarget ? {outcomesByTarget} : {})}}).state;
    const asked = [];
    for ( let step = 0; state.pendingRequests.length && (step < 12); step += 1 ) {
      const request = state.pendingRequests[0];
      if ( request.type === RESOLUTION_REQUEST_TYPES.CHOICE ) asked.push(request);
      const total = (request.payload.rollKind === "save-added-die") ? 2 : 18;
      state = resumeStagedActionResolution({state, response: {resolutionId: state.id, requestId: request.id, type: request.type,
        value: (request.type === RESOLUTION_REQUEST_TYPES.CHOICE) ? fate.value
          : {requestId: request.payload.rollRequest.id, resolutionId: state.id, type: request.payload.rollRequest.type, natural: total, total}}}).state;
    }
    return {state, asked};
  };
  // Both succeed on 18; the bearer's one use was planned from one snapshot, so its pool is offered for the first only.
  const both = run("resolution:foe-saves");
  assert.deepEqual(both.asked.map(request => [request.authority.userIds, request.payload.label, request.payload.options.map(option => option.value)]),
    [[["player-b"], "Its save succeeded. Change the result?", [fate.value, other.value, "keep"]],
      [["player-b"], "Its save succeeded. Change the result?", [other.value, "keep"]]]);
  assert.equal(both.state.mutationPlans.filter(plan => plan.payerRef === "Actor.seer").length, 1, "paid once");
  assert.equal(both.state.results.saveResolution.successes.length, 2, "18 - 2 still saves");
  // A save it can't fail rolls nothing to take dice off.
  const automatic = run("resolution:foe-automatic", {"token-orc": "automatic-success", "token-goblin": "automatic-success"});
  assert.deepEqual([automatic.asked.length, automatic.state.results.saveResolution.successes.length], [0, 2]);
  // Nor is a reroll offered on one it can't pass (a Plant against Blight); succeeding instead still is.
  const {succeededOnly: _foes, addDice: _dice, ...reroll} = fate;
  const failed = {"token-orc": "automatic-failure", "token-goblin": "automatic-success"};
  assert.equal(run("resolution:failed-reroll", failed, {...offer, options: [reroll]}).asked.length, 0);
  const instead = run("resolution:failed-instead", failed, {...offer, options: [{...reroll, succeed: true}]});
  assert.deepEqual([instead.asked.length, instead.state.results.saveResolution.successes.length], [1, 2]);
});

test("an ally's offer is its own controller's to decide, asked after the saver's own options are kept", () => {
  const charm = {schemaVersion: 1, id: "action:charm", label: "Charm", costs: {allOf: []}, targeting: {type: "single", required: true, count: 1},
    save: {ability: "wits", dc: {value: 13}}, effects: [{id: "effect-1", type: "condition", conditionId: "charmed", saveOutcomePolicy: "failure"}]};
  const plan = {ok: true, updates: {}, payments: []};
  const bard = {kind: "specific", userIds: ["player-b"]};
  const offer = {own: true, chooser: "target-controller", label: "x", options: [
    {value: "heroic", payerRef: "Actor.fighter", plan, label: "Heroic Inspiration"},
    {value: "ally-offer:Actor.bard:cc", payerRef: "Actor.bard", plan, rollMode: "advantage", label: "Bard's Countercharm", authority: bard}]};
  let state = planStagedActionResolution({id: "resolution:charm-ally", actorSystem: {resources: {action: {value: 1, max: 1}}, pools: []},
    action: {id: charm.id, type: "action", name: charm.label, system: {definition: charm}}, source: {actorId: "actor-source"},
    targets: [{id: "fighter", actorId: "actor-fighter", tokenId: "token-fighter", disposition: "enemy"}],
    save: {inspirationByTarget: {"token-fighter": offer}}}).state;
  const answer = value => {
    const request = state.pendingRequests[0];
    state = resumeStagedActionResolution({state, response: {resolutionId: state.id, requestId: request.id, type: request.type,
      value: typeof value === "function" ? value(request) : value}}).state;
    return request;
  };
  answer(request => ({requestId: request.payload.rollRequest.id, resolutionId: state.id, type: request.payload.rollRequest.type, natural: 4, total: 4}));
  const own = answer("keep");
  assert.deepEqual([own.chooser, own.payload.options.map(option => option.value)], ["target-controller", ["heroic", "keep"]],
    "the fighter's player is asked about its own Heroic Inspiration only");
  const ally = answer("ally-offer:Actor.bard:cc");
  assert.deepEqual([ally.authority, ally.payload.options.map(option => option.value)], [bard, ["ally-offer:Actor.bard:cc", "keep"]],
    "then the bard's player, about its Countercharm");
  answer(request => ({requestId: request.payload.rollRequest.id, resolutionId: state.id, type: request.payload.rollRequest.type, natural: 15, total: 15}));
  assert.equal(state.results.saveResolution.results[0].success, true);
  assert.ok(state.mutationPlans.some(entry => (entry.type === "resourcePayment") && (entry.payerRef === "Actor.bard")), "the bard pays");
});

test("rerolls a feature offers: Disciplined Survivor paid from its pool, Halfling Luck free and only on a natural 1", async () => {
  const {withTestOffers} = await import("../module/resolvers/foundry-multiplayer-runtime.mjs");
  const roller = items => ({uuid: "Actor.hero", name: "Hero", items});
  const survivor = {id: "ds", name: "Disciplined Survivor", system: {active: true}, flags: {wildpath: {testOffer: {tests: ["save"], reroll: true,
    pool: "monk-s-focus"}}}};
  const luck = {id: "luck", name: "Luck", system: {active: true}, flags: {wildpath: {testOffer: {tests: ["check", "save", "attack"], reroll: true,
    natural: 1}}}};
  const system = focus => ({resources: {}, pools: [{id: "monk-s-focus", value: focus, max: 5}]});
  const paid = withTestOffers(null, roller([survivor]), system(2), {}, "save", {chooser: "target-controller"});
  assert.deepEqual(paid.options.map(option => [option.value, !!option.plan, option.natural]), [["test-offer:ds", true, undefined]]);
  assert.equal(withTestOffers(null, roller([survivor]), system(0), {}, "save", {}), null, "no Focus Point left");
  const free = withTestOffers(null, roller([luck]), system(0), {}, "attack", {chooser: "source-controller"});
  assert.deepEqual(free.options.map(option => [option.natural, option.plan ?? null]), [[1, null]]);

  const save = {schemaVersion: 1, id: "action:trip", label: "Trip", costs: {allOf: []}, targeting: {type: "single", required: true, count: 1},
    save: {ability: "might", dc: {value: 12}}, effects: [{id: "effect-1", type: "condition", conditionId: "prone", saveOutcomePolicy: "failure"}]};
  const offer = withTestOffers(null, roller([luck]), system(0), {}, "save", {chooser: "target-controller"});
  const run = natural => {
    let state = planStagedActionResolution({id: `resolution:luck-${natural}`, actorSystem: {resources: {action: {value: 1, max: 1}}, pools: []},
      action: {id: save.id, type: "action", name: save.label, system: {definition: save}}, source: {actorId: "actor-source"},
      targets: [{id: "hero", actorId: "actor-hero", tokenId: "token-hero", disposition: "enemy"}],
      save: {inspirationByTarget: {"token-hero": offer}}}).state;
    const request = state.pendingRequests[0];
    state = resumeStagedActionResolution({state, response: {resolutionId: state.id, requestId: request.id, type: request.type,
      value: {requestId: request.payload.rollRequest.id, resolutionId: state.id, type: request.payload.rollRequest.type, natural, total: natural}}}).state;
    return state;
  };
  assert.equal(run(1).pendingRequests[0]?.type, "choice", "a natural 1 offers Luck");
  const five = run(5);
  assert.deepEqual([five.pendingRequests.length, five.results.saveResolution.results[0].success], [0, false], "a failed 5 does not");
});

test("its creature's spell save DC bonus (Innate Sorcery's `dc.spell`) adds to the DC its Action resolves", () => {
  const charm = {schemaVersion: 1, id: "action:charm", label: "Charm", tags: ["spell"], costs: {allOf: []},
    targeting: {type: "single", required: true, count: 1}, save: {ability: "wits", dc: {value: 13}},
    effects: [{id: "effect-1", type: "condition", conditionId: "charmed", saveOutcomePolicy: "failure"}]};
  const state = planStagedActionResolution({id: "resolution:dc", actorSystem: {resources: {action: {value: 1, max: 1}}, pools: []},
    action: {id: charm.id, type: "action", name: charm.label, system: {definition: charm}}, source: {actorId: "actor-source"},
    targets: [{id: "hero", actorId: "actor-hero", tokenId: "token-hero", disposition: "enemy"}], save: {dcBonus: 1}}).state;
  assert.equal(state.pendingRequests[0].payload.rollRequest.dc?.value ?? state.pendingRequests[0].payload.rollRequest.dc, 14);
});

test("an effect with a maxSize skips a bigger creature (Eldritch Smite's Prone: Huge or smaller); Prone is the warlock's choice", async () => {
  const fs = await import("node:fs");
  const {resolveActionEffects} = await import("../module/resolvers/action-resolver.mjs");
  const prone = [{id: "effect-1", type: "condition", conditionId: "prone", maxSize: "huge"}];
  const targetsOf = size => ({targetContexts: [{target: {id: "t", tokenId: "t"}, size, selected: true}]});
  const planned = size => resolveActionEffects({effects: prone, targetResolution: targetsOf(size), actionContext: {source: {}}}).mutationPlans.length;
  assert.deepEqual([planned("huge"), planned("gargantuan"), planned(null)], [1, 0, 1]);
  const {createResolvedActionPreview} = await import("../module/helpers/action-configuration.mjs");
  const smite = JSON.parse(fs.readFileSync("packs/_source/srd-items/eldritch-smite-phbinvEldritchSm.json", "utf8")).system.definition;
  const actorSystem = {resources: {action: {value: 1, max: 1}, reaction: {value: 1, max: 1}},
    classes: [{id: "warlock", level: 5, spellcasting: {progression: "pact"}}], pools: [{id: "spell-slot.pact", value: 2, max: 2}]};
  const effects = choices => createResolvedActionPreview({definition: smite, actorSystem, choices: {"spell-slot": {resourceId: "spell-slot.pact"},
    ...choices}}).configuration.effectiveDefinition.effects.map(effect => effect.conditionId);
  assert.deepEqual([effects({prone: "prone"}), effects({prone: "standing"})], [["prone"], []], "Prone, or not: the warlock's choice");
});

test("a reroll's own mode is one more source: Advantage cancels one Disadvantage, not two", () => {
  const charm = {schemaVersion: 1, id: "action:charm", label: "Charm", costs: {allOf: []}, targeting: {type: "single", required: true, count: 1},
    save: {ability: "wits", dc: {value: 13}}, effects: [{id: "effect-1", type: "condition", conditionId: "charmed", saveOutcomePolicy: "failure"}]};
  const offer = {own: true, chooser: "target-controller", label: "x", options: [{value: "ally", payerRef: "Actor.bard",
    plan: {ok: true, updates: {}, payments: []}, rollMode: "advantage", label: "Countercharm"}]};
  const rerollMode = sources => {
    let state = planStagedActionResolution({id: `resolution:modes-${sources.length}`, actorSystem: {resources: {action: {value: 1, max: 1}}, pools: []},
      action: {id: charm.id, type: "action", name: charm.label, system: {definition: charm}}, source: {actorId: "actor-source"},
      targets: [{id: "fighter", actorId: "actor-fighter", tokenId: "token-fighter", disposition: "enemy"}],
      save: {inspirationByTarget: {"token-fighter": offer}, rollModesByTarget: {"token-fighter": "disadvantage"},
        rollModeSourcesByTarget: {"token-fighter": sources}}}).state;
    const answer = value => {
      const request = state.pendingRequests[0];
      state = resumeStagedActionResolution({state, response: {resolutionId: state.id, requestId: request.id, type: request.type,
        value: typeof value === "function" ? value(request) : value}}).state;
      return request;
    };
    answer(request => ({requestId: request.payload.rollRequest.id, resolutionId: state.id, type: request.payload.rollRequest.type, natural: 4, total: 4}));
    answer("ally");
    return state.pendingRequests[0].payload.rollRequest.rollMode;
  };
  assert.equal(rerollMode(["disadvantage"]), "normal");
  assert.equal(rerollMode(["disadvantage", "disadvantage"]), "disadvantage", "two sources of Disadvantage outweigh it");
});

test("an attack's or check's reroll keeps its own bonus and adds its mode as one more source", () => {
  const offer = {own: true, chooser: "source-controller", label: "x", options: [{value: "ally", payerRef: "Actor.bard",
    plan: {ok: true, updates: {}, payments: []}, rollMode: "advantage", bonus: 3, label: "Reroll"}]};
  const run = (definition, input) => {
    let state = planStagedActionResolution({id: `resolution:reroll-${definition.id}`, actorSystem: {resources: {action: {value: 1, max: 1}}, pools: []},
      action: {id: definition.id, type: "action", name: definition.label, system: {definition}}, source: {actorId: "actor-source"},
      targets: [{id: "foe", actorId: "actor-foe", tokenId: "token-foe", disposition: "enemy"}], ...input}).state;
    const answer = value => {
      const request = state.pendingRequests[0];
      state = resumeStagedActionResolution({state, response: {resolutionId: state.id, requestId: request.id, type: request.type,
        value: typeof value === "function" ? value(request) : value}}).state;
    };
    answer(request => ({requestId: request.payload.rollRequest.id, resolutionId: state.id, type: request.payload.rollRequest.type, natural: 2, total: 4}));
    answer("ally");
    const {rollMode, expected} = state.pendingRequests[0].payload.rollRequest;
    return [rollMode, expected.modifierTotal];
  };
  const base = {schemaVersion: 1, costs: {allOf: []}, targeting: {type: "single", required: true, count: 1}};
  const strike = {...base, id: "action:strike", label: "Strike", attack: {type: "melee", statistic: "weapon", defenseKey: "ac"}};
  assert.deepEqual(run(strike, {attack: {modifierTotal: 2, defense: 30, rollMode: "disadvantage", rollModeSources: ["disadvantage"], inspiration: offer}}),
    ["normal", 5], "the attack's reroll: +3, and its Advantage cancels the one Disadvantage");
  const shove = {...base, id: "action:test", label: "Test", check: {ability: "might", dc: {value: 25}}};
  assert.deepEqual(run(shove, {check: {modifierTotal: 2, dc: 25, rollMode: "disadvantage", rollModeSources: ["disadvantage", "disadvantage"],
    inspiration: offer}}), ["disadvantage", 5], "a check's: two sources of Disadvantage outweigh it");
});

test("an effect `whenDamaged` is only on a creature its Action damaged (a fall's Prone, unless it took no damage)", async () => {
  const {resolveActionEffects} = await import("../module/resolvers/action-resolver.mjs");
  const prone = [{id: "fall-prone", type: "condition", conditionId: "prone", whenDamaged: true}];
  const targetResolution = {targetContexts: [{target: {id: "t", tokenId: "tok"}, selected: true}]};
  const planned = damagedTargets => resolveActionEffects({effects: prone, targetResolution, actionContext: {source: {}}, damagedTargets})
    .mutationPlans.length;
  const wrapped = {targetContexts: [{target: {id: "token:s.tok", target: {id: "tok", tokenId: "tok"}, size: "medium"}, selected: true}]};
  assert.equal(resolveActionEffects({effects: prone, targetResolution: wrapped, actionContext: {source: {}}, damagedTargets: [{tokenId: "tok"}]})
    .mutationPlans.length, 1, "the runtime's candidate (its ref inside `target`) is matched by its Token");
  assert.deepEqual([planned([{tokenId: "tok"}]), planned([]), planned(null)], [1, 0, 1],
    "damaged: Prone; immune to it: standing; no damage information: as before");
});

test("an effect `appliesTo: \"source\"` lands on the Action's user, not its target (Resurrection's Spell Taxed)", async () => {
  const {resolveActionEffects} = await import("../module/resolvers/action-resolver.mjs");
  const {actionDefinitionToResolverInput} = await import("../module/helpers/action-definitions.mjs");
  const definition = {schemaVersion: 1, id: "action:taxing", label: "Taxing Cast", costs: {allOf: []}, targeting: {type: "single"},
    effects: [{id: "taxed", type: "effect", name: "Spell Taxed", appliesTo: "source", ruleElements: []}]};
  const effects = actionDefinitionToResolverInput(definition).effects;
  assert.equal(effects.conditions[0].appliesTo, "source", "the definition carries it to the resolver");
  const targetResolution = {targetContexts: [{target: {id: "dead", tokenId: "dead"}, selected: true}]};
  const resolved = resolveActionEffects({effects, targetResolution, actionContext: {source: {actorId: "caster", tokenId: "caster-token"}}});
  assert.deepEqual(resolved.mutationPlans.map(plan => plan.target), ["token:caster-token"]);
  assert.equal(resolveActionEffects({effects, targetResolution, actionContext: {source: null}}).ok, false, "no user: it fails, never a guess");
});

test("through the pipeline: a fall's Prone only on a creature it damaged, Eldritch Smite's Prone only on one Huge or smaller", () => {
  const planned = ({amount=4, size=null, effect}) => {
    const definition = {schemaVersion: 1, id: "action:test-effects", label: "Test", costs: {allOf: []}, targeting: {type: "single", required: true, count: 1},
      damage: [{id: "hit", expression: {type: "constant", value: amount}, damageType: "bludgeoning"}], effects: [effect]};
    const target = {id: "t", actorId: "actor-t", tokenId: "tok", disposition: "enemy", ...(size ? {size} : {})};
    const actor = {id: "actor-t", uuid: "Actor.actor-t", system: {resources: {health: {value: 10, max: 10}}}};
    const {state} = planStagedActionResolution({id: `resolution:effects-${amount}-${size}`, actorSystem: {resources: {action: {value: 1, max: 1}}, pools: []},
      action: {id: definition.id, type: "action", name: "Test", system: {definition}}, source: {actorId: "a"}, targets: [target],
      // Its size comes with its footprint, as the runtime's targeting candidates carry it.
      ...(size ? {targeting: {candidates: [{id: "t", target, size}]}} : {}),
      durability: true, targetActors: {"actor-t": actor, "Actor.actor-t": actor, "actor:actor-t": actor}});
    return state.mutationPlans.some(plan => plan.type === "conditionEffect");
  };
  const fallProne = {id: "fall-prone", type: "condition", conditionId: "prone", whenDamaged: true};
  assert.deepEqual([planned({amount: 4, effect: fallProne}), planned({amount: 0, effect: fallProne})], [true, false]);
  const smiteProne = {id: "effect-1", type: "condition", conditionId: "prone", maxSize: "huge"};
  assert.deepEqual([planned({size: "huge", effect: smiteProne}), planned({size: "gargantuan", effect: smiteProne})], [true, false]);
});

test("Heightened Focus' Step of the Wind: the monk Disengages and Dashes, the creature it picks is Carried unless it is Huge or bigger", async () => {
  const fs = await import("node:fs");
  const file = fs.readdirSync("packs/_source/srd-items").find(name => name.startsWith("heightened-focus-step-of-the-wind"));
  const definition = JSON.parse(fs.readFileSync(`packs/_source/srd-items/${file}`, "utf8")).system.definition;
  const square = x => ({type: "TokenGridFootprint", topology: "square", size: "medium", effectiveSize: "medium", anchor: {x, y: 0}, fields: [{x, y: 0}]});
  const effects = size => {
    const target = {id: "ally", actorId: "actor-ally", tokenId: "ally-token", disposition: "ally", size};
    const {state} = planStagedActionResolution({id: `resolution:carry-${size}`, actorSystem: {resources: {bonus: {value: 1, max: 1}},
      pools: [{id: "monk-s-focus", value: 2, max: 2}]}, action: {id: definition.id, type: "action", name: "Step", system: {definition}},
      source: {actorId: "monk", tokenId: "monk-token"}, targets: [target], targeting: {candidates: [{id: "ally", target, size}]},
      // Side by side, within its 5-foot reach.
      context: {spatial: {gridDistance: 5, sourceFootprint: square(0), targetFootprints: [{target, footprint: square(1)}]}}});
    return state.mutationPlans.filter(plan => plan.type === "conditionEffect").map(plan => [plan.conditionId, String(plan.target?.target?.tokenId ?? plan.target)]).sort();
  };
  assert.deepEqual(effects("medium"), [["carried", "ally-token"], ["dashing", "token:monk-token"], ["disengaged", "token:monk-token"]]);
  assert.deepEqual(effects("huge"), [["dashing", "token:monk-token"], ["disengaged", "token:monk-token"]],
    "a Huge creature is too big to carry; the monk still Disengages and Dashes");
});

test("Daze: once its creature moves, acts or takes a Bonus Action, the other two are capped at 0", async () => {
  const fs = await import("node:fs");
  const {resourceCapsFromRuleElements} = await import("../module/helpers/rule-elements.mjs");
  const daze = JSON.parse(fs.readFileSync("packs/_source/srd-items/devious-strikes-daze-phbrgeDeviousStr.json", "utf8"));
  const [effect] = daze.system.definition.effects;
  const caps = spent => resourceCapsFromRuleElements([{ruleElements: effect.ruleElements}], {actorSystem: {resources: {
    movement: {spent: spent.movement ?? 0}, action: {spent: spent.action ?? 0}, bonus: {spent: spent.bonus ?? 0}}}});
  assert.deepEqual(caps({}), {}, "nothing used yet: anything is open");
  assert.deepEqual(caps({movement: 5}), {action: 0, bonus: 0}, "it moved: no action or Bonus Action");
  assert.deepEqual(caps({action: 1}), {movement: 0, bonus: 0});
});

test("Knock Out ends when its creature takes damage, but not from the hit that knocked it out", async () => {
  const {endEffectsWhenDamaged} = await import("../module/resolvers/foundry-multiplayer-runtime.mjs");
  const deleted = [];
  const out = {id: "out", flags: {wildpath: {conditionEffect: {metadata: {endsWhen: "damaged", resolutionIds: ["hit"]}}}}};
  const actor = {effects: [out, {id: "other", flags: {}}], deleteEmbeddedDocuments: async (_type, ids) => deleted.push(...ids)};
  const fromUuid = async () => ({actor});
  const state = id => ({id, mutationPlans: [{type: "durabilityDamage", target: {uuid: "Scene.s.Token.t"}, plan: {ok: true, amount: 6}}]});
  assert.deepEqual(await endEffectsWhenDamaged({state: state("hit")}, {fromUuid}), [], "the knocking-out hit's own damage");
  assert.deepEqual(await endEffectsWhenDamaged({state: state("later")}, {fromUuid}), ["out"], "any later damage wakes it");
  assert.deepEqual(deleted, ["out"]);
});

test("Heightened Spell: its caster picks one target, which saves with Disadvantage; Careful: the picked ones succeed and take nothing", () => {
  const base = {schemaVersion: 1, id: "action:burst", label: "Burst", tags: ["spell"], costs: {allOf: []},
    targeting: {type: "multiple", required: true, count: 2}, damage: [{id: "fire", expression: {type: "constant", value: 8}, damageType: "fire",
      saveOutcomePolicy: {success: "half", failure: "full"}}]};
  const targets = [{id: "ally", actorId: "actor-ally", tokenId: "tok-ally", disposition: "friendly", name: "Ally"},
    {id: "foe", actorId: "actor-foe", tokenId: "tok-foe", disposition: "enemy", name: "Foe"}];
  const actors = Object.fromEntries(targets.flatMap(target => {
    const actor = {id: target.actorId, uuid: `Actor.${target.actorId}`, system: {resources: {health: {value: 20, max: 20}}}};
    return [[target.actorId, actor], [actor.uuid, actor], [`actor:${target.actorId}`, actor], [target.id, actor], [target.tokenId, actor],
      [`token:${target.tokenId}`, actor]];
  }));
  const plan = save => planStagedActionResolution({id: `resolution:${Object.keys(save).join("-")}`, actorSystem: {resources: {action: {value: 1, max: 1}}, pools: []},
    action: {id: base.id, type: "action", name: "Burst", system: {definition: {...base, save: {ability: "agility", dc: {value: 15}, ...save}}}},
    source: {actorId: "caster", disposition: "friendly"}, targets, durability: true, targetActors: actors}).state;
  const answer = (state, value) => resumeStagedActionResolution({state, response: {resolutionId: state.id, requestId: state.pendingRequests[0].id,
    type: state.pendingRequests[0].type, value}, services: {targetActors: actors}}).state;
  // Heightened: asked which; the foe's save then rolls with Disadvantage.
  let state = plan({heightened: true});
  assert.equal(state.pendingRequests[0].payload.id, "heightened");
  state = answer(state, "tok-foe");
  const modes = Object.fromEntries(state.pendingRequests.map(request => [request.payload.rollRequest?.source?.tokenId ?? request.payload.rollRequest?.target?.tokenId,
    request.payload.rollRequest?.rollMode]));
  assert.equal(Object.values(modes).filter(mode => mode === "disadvantage").length, 1, JSON.stringify(modes));
  // Careful: asked with its ally ticked; the ally then succeeds without rolling and takes no damage.
  state = plan({careful: 1});
  assert.deepEqual([state.pendingRequests[0].payload.id, state.pendingRequests[0].payload.defaultValue, state.pendingRequests[0].payload.max],
    ["careful", ["tok-ally"], 1]);
  state = answer(state, ["tok-ally"]);
  assert.equal(state.pendingRequests.length, 1, "only the foe rolls");
  const roll = state.pendingRequests[0].payload.rollRequest;
  state = answer(state, {requestId: roll.id, resolutionId: state.id, type: roll.type, natural: 2, total: 2});
  const damage = Object.fromEntries(state.mutationPlans.filter(entry => entry.type === "durabilityDamage")
    .map(entry => [entry.target.tokenId, entry.plan.amount]));
  assert.deepEqual(damage, {"tok-ally": 0, "tok-foe": 8}, "the ally succeeds and takes nothing; the foe fails");
  // Sculpt Spells: asked for creatures that are no enemy, as many as its expression says; with only foes, never asked.
  const spared = {type: "add", terms: [{type: "constant", value: 1}, {type: "context", path: "castLevel"}]};
  state = plan({spared});
  assert.deepEqual([state.pendingRequests[0].payload.id, state.pendingRequests[0].payload.defaultValue, state.pendingRequests[0].payload.max,
    state.pendingRequests[0].payload.options.map(option => option.value)], ["spared", ["tok-ally"], 1, ["tok-ally"]]);
  assert.equal(answer(state, ["tok-ally"]).pendingRequests.length, 1, "only the foe rolls");
  assert.equal(answer(state, []).pendingRequests.length, 2, "nobody spared: both roll");
  state = answer(plan({spared, careful: 1}), ["tok-ally"]);
  assert.equal(state.pendingRequests[0].payload.id, "careful", "Careful Spell is still asked after it");
  targets[0].disposition = "enemy";
  assert.equal(plan({spared}).pendingRequests.length, 2, "two enemies: nothing asked, both roll");
});

test("zeroHpFor (Death Ward): a ward on an effect drops its creature to 1 instead, naming the effect that then ends", async () => {
  const {zeroHpFor} = await import("../module/resolvers/foundry-multiplayer-runtime.mjs");
  const ward = {uuid: "Actor.x.ActiveEffect.ward", name: "Protection from Death", disabled: false, system: {ruleElements: [{type: "Trigger",
    data: {kind: "zero-hp", event: "health.zero", zeroHp: {mode: "set", hitPoints: 1}}}]}};
  const actor = {items: [], effects: [ward]};
  assert.deepEqual(zeroHpFor(actor, {pools: []}), {name: "Protection from Death", mode: "set", hitPoints: 1, effectUuid: ward.uuid});
  assert.equal(zeroHpFor({items: [], effects: [{...ward, disabled: true}]}, {pools: []}), null, "a disabled one does nothing");
});

test("Failure by 5 or More (a Homunculus's Bite): its condition lands only on a save failed by that much", () => {
  const bite = {schemaVersion: 1, id: "action:bite", label: "Bite", costs: {allOf: []}, targeting: {type: "single", required: true, count: 1},
    save: {ability: "fortitude", dc: {value: 12}}, effects: [
      {id: "effect-1", type: "condition", conditionId: "poisoned", saveOutcomePolicy: "failure"},
      {id: "effect-2", type: "condition", conditionId: "unconscious", saveOutcomePolicy: {failedBy: 5}, metadata: {endsWhen: "damaged"}}]};
  assert.equal(validateActionDefinition(bite).ok, true);
  const conditionsAfter = total => {
    let state = planStagedActionResolution({id: `resolution:bite-${total}`, actorSystem: {resources: {action: {value: 1, max: 1}}, pools: []},
      action: {id: bite.id, type: "action", name: bite.label, system: {definition: bite}}, source: {actorId: "actor-source"},
      targets: [{id: "fighter", actorId: "actor-fighter", tokenId: "token-fighter", disposition: "enemy"}]}).state;
    const request = state.pendingRequests[0];
    state = resumeStagedActionResolution({state, response: {resolutionId: state.id, requestId: request.id, type: request.type,
      value: {requestId: request.payload.rollRequest.id, resolutionId: state.id, type: request.payload.rollRequest.type, natural: total, total}}}).state;
    return state.mutationPlans.map(entry => entry.conditionId).filter(Boolean).sort();
  };
  assert.deepEqual(conditionsAfter(7), ["poisoned", "unconscious"], "7 against DC 12 fails by 5");
  assert.deepEqual(conditionsAfter(8), ["poisoned"], "8 fails by 4");
  assert.deepEqual(conditionsAfter(12), [], "a success");
});

test("an effect that ends when its creature is attacked remembers the resolution that applied it", () => {
  const strike = {schemaVersion: 1, id: "action:stun", label: "Stunning Strike", costs: {allOf: []}, targeting: {type: "single", required: true, count: 1},
    save: {ability: "fortitude", dc: {value: 12}}, effects: [{id: "effect-1", type: "effect", name: "Off Balance", saveOutcomePolicy: "success",
      endsWhen: "attacked", ruleElements: [{schemaVersion: 1, id: "off-balance", type: "RollMode", data: {domains: ["attacked"], mode: "advantage"}}]}]};
  assert.equal(validateActionDefinition(strike).ok, true);
  let state = planStagedActionResolution({id: "resolution:child", ancestry: [{id: "resolution:attack"}], actorSystem: {resources: {}, pools: []},
    action: {id: strike.id, type: "action", name: strike.label, system: {definition: strike}}, source: {actorId: "actor-source"},
    targets: [{id: "fighter", actorId: "actor-fighter", tokenId: "token-fighter", disposition: "enemy"}]}).state;
  const request = state.pendingRequests[0];
  state = resumeStagedActionResolution({state, response: {resolutionId: state.id, requestId: request.id, type: request.type,
    value: {requestId: request.payload.rollRequest.id, resolutionId: state.id, type: request.payload.rollRequest.type, natural: 15, total: 15}}}).state;
  const plan = state.mutationPlans.find(entry => JSON.stringify(entry).includes("attacked"));
  assert.ok(plan, JSON.stringify(state.mutationPlans).slice(0, 400));
  assert.match(JSON.stringify(plan), /"resolutionIds":\["resolution:child"/u);
});

test("an effect whose save repeats on damage remembers the resolution that applied it and the one it answered", () => {
  const strike = {schemaVersion: 1, id: "action:stun", label: "Dazing Jab", costs: {allOf: []}, targeting: {type: "single", required: true, count: 1},
    save: {ability: "fortitude", dc: {value: 12}}, effects: [{id: "effect-1", type: "effect", name: "Off Balance", saveOutcomePolicy: "failure",
      repeatOnDamage: true, ruleElements: [{schemaVersion: 1, id: "off-balance", type: "RollMode", data: {domains: ["attacked"], mode: "advantage"}}]}]};
  assert.equal(validateActionDefinition(strike).ok, true);
  let state = planStagedActionResolution({id: "resolution:child", ancestry: [{id: "resolution:attack"}], actorSystem: {resources: {}, pools: []},
    action: {id: strike.id, type: "action", name: strike.label, system: {definition: strike}}, source: {actorId: "actor-source"},
    targets: [{id: "fighter", actorId: "actor-fighter", tokenId: "token-fighter", disposition: "enemy"}]}).state;
  const request = state.pendingRequests[0];
  state = resumeStagedActionResolution({state, response: {resolutionId: state.id, requestId: request.id, type: request.type,
    value: {requestId: request.payload.rollRequest.id, resolutionId: state.id, type: request.payload.rollRequest.type, natural: 2, total: 2}}}).state;
  const plan = state.mutationPlans.find(entry => JSON.stringify(entry).includes("off-balance"));
  assert.ok(plan, JSON.stringify(state.mutationPlans).slice(0, 400));
  assert.match(JSON.stringify(plan), /"resolutionIds":\["resolution:child","resolution:attack"\]/u);
});

test("Boon of Combat Prowess (SRD): a missed attack, even a natural 1, hits instead, not as a critical hit, for its use", async () => {
  const fs = await import("node:fs");
  const {withTestOffers} = await import("../module/resolvers/foundry-multiplayer-runtime.mjs");
  const item = JSON.parse(fs.readFileSync("packs/_source/srd-items/boon-of-combat-prowess-phbBoonofCombatP.json", "utf8"));
  const system = {resources: {}, pools: [{id: "boon-of-combat-prowess", value: 1, max: 1}]};
  const offer = withTestOffers(null, {uuid: "Actor.fighter", name: "Fighter", items: [{id: item._id, name: item.name, flags: item.flags,
    system: item.system}]}, system, null, "attack");
  assert.equal(offer.options[0].forceHit, true);
  assert.equal(withTestOffers(null, {uuid: "Actor.fighter", items: [{id: item._id, flags: item.flags, system: item.system}]},
    {resources: {}, pools: [{id: "boon-of-combat-prowess", value: 0, max: 1}]}, null, "attack"), null, "used this turn");
  const definition = {schemaVersion: 1, id: "action:stab", label: "Stab", costs: {allOf: []}, targeting: {type: "single", required: true, count: 1},
    attack: {type: "melee", statistic: "weapon", defenseKey: "ac"}};
  const run = die => {
    let state = planStagedActionResolution({id: `resolution:aim-${die}`, actorSystem: system, action: {id: definition.id, type: "action",
      name: definition.label, system: {definition}}, source: {actorId: "actor-fighter"},
      targeting: {required: true, candidates: [{id: "orc", target: {id: "orc", actorId: "actor-orc", tokenId: "token-orc", disposition: "enemy",
        defenses: {ac: {value: 15}}}, actor: {id: "actor-orc"}, disposition: "enemy", kind: "creature"}]},
      attack: {modifierTotal: 2, inspiration: offer}}).state;
    const answer = value => {
      const request = state.pendingRequests[0];
      state = resumeStagedActionResolution({state, response: {resolutionId: state.id, requestId: request.id, type: request.type,
        value: typeof value === "function" ? value(request) : value}}).state;
    };
    answer(request => ({requestId: request.payload.rollRequest.id, resolutionId: state.id, type: request.payload.rollRequest.type, die}));
    answer(offer.options[0].value);
    return state;
  };
  for ( const die of [8, 1] ) {
    const state = run(die);
    assert.equal(state.results.attackResolution.hits[0]?.outcome, "hit", `a ${die}: ${JSON.stringify(state.errors ?? []).slice(0, 300)}`);
    assert.ok(state.mutationPlans.some(plan => (plan.type === "resourcePayment") && (plan.payerRef === "Actor.fighter")), "its use is spent");
  }
});

test("a counted repeated save (Prismatic Spray's Indigo): its tally kept on the effect, three of a kind ending it", async () => {
  const {createFoundryAutomationDispatcher, tallyRepeatSave, repeatFailedDefinition} = await import("../module/adapters/foundry-v14-automation-dispatcher.mjs");
  // The tally on its own: one success ends a plain repeat; counts need that many, not in a row; no failures never ends it.
  assert.deepEqual(tallyRepeatSave({}, true), {tally: {successes: 1, failures: 0}, ends: true});
  assert.deepEqual(tallyRepeatSave({}, false), {tally: {successes: 0, failures: 1}, ends: false});
  assert.deepEqual(tallyRepeatSave({successes: 3, tally: {successes: 1, failures: 4}}, true), {tally: {successes: 2, failures: 4}, ends: false});
  assert.deepEqual(tallyRepeatSave({successes: 3, failures: 3, tally: {successes: 2, failures: 2}}, false), {tally: {successes: 2, failures: 3}, ends: true});

  const petrified = [{id: "failed-1", type: "condition", conditionId: "petrified"}];
  const indigo = {timing: "turnEnd", ability: "fortitude", dc: 17, successes: 3, failures: 3, failed: petrified};
  const restrained = {...effect("restrained", "action:prismatic-spray", "s", indigo), statuses: new Set(["restrained"]), disabled: false};
  const [group] = repeatSaveGroups([restrained], "turn.ended");
  assert.deepEqual([group.successes, group.failures, group.failed, group.tally], [3, 3, petrified, undefined]);
  const failed = repeatFailedDefinition(group);
  assert.equal(validateActionDefinition(failed).ok, true);
  assert.deepEqual([failed.effects, failed.tags, repeatFailedDefinition({...group, failed: undefined})], [petrified, undefined, null]);

  // The dispatcher: each save rolled as its own Action, its outcome counted on the effect, the third failure petrifying.
  const outcomes = [false, true, false, false];
  const ran = [];
  const coordinator = {resolveAuthorityAction: async ({resolved, onComplete}) => {
    const id = resolved.action.system.definition.id;
    ran.push(id.split(":")[1]);
    const saved = id.startsWith("action:repeat-save") ? outcomes.shift() : null;
    const state = {status: "completed", results: (saved == null) ? {} : {saveResolution: saved ? {successes: [{}], failures: []} : {successes: [], failures: [{}]}}};
    onComplete({state});
    return {ok: true, state};
  }};
  const automation = createFoundryAutomationDispatcher({game: {user: {id: "gm"}, users: {activeGM: {id: "gm"}}}, coordinator,
    resolveAction: async ({action}) => ({ok: true, action})});
  const effects = [restrained];
  effects.get = id => effects.find(entry => entry.id === id);
  const deleted = [];
  const causes = [];
  const actor = {id: "a", uuid: "Actor.a", items: [], statuses: new Set(["restrained"]), effects,
    async updateEmbeddedDocuments(type, updates) { for ( const {_id, ...flat} of updates ) effects.get(_id).flags.wildpath.repeatTally = flat["flags.wildpath.repeatTally"]; },
    async deleteEmbeddedDocuments(type, ids, options) { deleted.push(...ids); causes.push(options); effects.splice(0, effects.length, ...effects.filter(entry => !ids.includes(entry.id))); }};
  for ( let turn = 0; turn < 3; turn++ ) await automation.dispatch("turn.ended", {actor});
  assert.deepEqual([restrained.flags.wildpath.repeatTally, deleted], [{successes: 1, failures: 2}, []], "a failure, a success, a failure: still held");
  await automation.dispatch("turn.ended", {actor});
  assert.deepEqual(ran, ["repeat-save", "repeat-save", "repeat-save", "repeat-save", "repeat-failed"], "the third failure gives its Petrified");
  assert.deepEqual(deleted, ["restrained"], "and ends the Restrained");
  // A plain repeat's success tells its effects' `effect.ended` Triggers so (a Harpy's immunity); a last failure does not.
  effects.push(effect("charmed", "action:song", "s", {timing: "turnEnd", ability: "wits", dc: 11}));
  outcomes.push(true);
  await automation.dispatch("turn.ended", {actor});
  assert.deepEqual([deleted, causes], [["restrained", "charmed"], [{}, {wildpath: {endedBy: "repeatSave"}}]]);

  // Its Petrified failing to land keeps the Restrained and its tally, so the next failure tries again.
  const held = {...effect("restrained", "action:prismatic-spray", "s", indigo), statuses: new Set(["restrained"]), disabled: false};
  held.flags.wildpath.repeatTally = {successes: 0, failures: 2};
  effects.push(held);
  outcomes.push(false);
  const refusing = createFoundryAutomationDispatcher({game: {user: {id: "gm"}, users: {activeGM: {id: "gm"}}},
    coordinator: {resolveAuthorityAction: async args => (args.resolved.action.system.definition.id.startsWith("action:repeat-failed")
      ? (args.onComplete({state: {status: "failed"}}), {ok: false, state: {status: "failed"}}) : coordinator.resolveAuthorityAction(args))},
    resolveAction: async ({action}) => ({ok: true, action})});
  deleted.length = 0;
  await refusing.dispatch("turn.ended", {actor});
  assert.deepEqual([deleted, held.flags.wildpath.repeatTally], [[], {successes: 0, failures: 2}], "the Restrained is kept");
});

test("a counted save's last failure giving one of its own effects again, in place, keeps that one and ends the rest", async () => {
  const {createFoundryAutomationDispatcher} = await import("../module/adapters/foundry-v14-automation-dispatcher.mjs");
  const sting = {timing: "turnEnd", ability: "fortitude", dc: 12, failures: 1, failed: [{id: "worse", type: "effect", slug: "numb", name: "Numb", ruleElements: []}]};
  const effects = ["numb", "slow"].map(id => ({...effect(id, "action:sting", "s", sting), statuses: new Set([id]), disabled: false}));
  effects.get = id => effects.find(entry => entry.id === id);
  const deleted = [], updated = [];
  const actor = {id: "a", uuid: "Actor.a", items: [], statuses: new Set(), effects,
    async updateEmbeddedDocuments(_type, updates) { updated.push(...updates); },
    async deleteEmbeddedDocuments(_type, ids) { deleted.push(...ids); }};
  const automation = createFoundryAutomationDispatcher({game: {user: {id: "gm"}, users: {activeGM: {id: "gm"}}},
    coordinator: {resolveAuthorityAction: async ({resolved, onComplete}) => {
      const gives = resolved.action.system.definition.id.startsWith("action:repeat-failed");
      if ( gives ) Object.assign(effects.get("numb").flags.wildpath.conditionEffect.metadata, {actionDefinitionId: resolved.action.id});
      onComplete({state: {status: "completed", results: gives ? {} : {saveResolution: {successes: [], failures: [{}]}}}});
      return {ok: true};
    }}, resolveAction: async ({action}) => ({ok: true, action})});
  await automation.dispatch("turn.ended", {actor});
  assert.deepEqual(deleted, ["slow"], "the one the failure gave stays");
  assert.deepEqual(updated, [{_id: "numb", "flags.wildpath.repeatTally": null, "flags.wildpath.conditionEffect.metadata.repeatSave": null}],
    "and repeats the old save no more");
});

test("a counted repeat's counts and its failed effects are validated, and kept on the effect as it lands", () => {
  const fumes = {schemaVersion: 1, id: "action:fumes", label: "Burnt Othur Fumes", costs: {allOf: []},
    targeting: {type: "single", required: true, count: 1}, save: {ability: "fortitude", dc: {value: 13}},
    effects: [{id: "effect-1", type: "effect", name: "Burnt Othur Fumes", ruleElements: [], saveOutcomePolicy: "failure", repeatSave: "turnStart",
      repeatDamage: [{id: "repeat-damage-1", expression: {type: "dice", number: 1, faces: 6}, damageType: "poison"}],
      metadata: {repeatSave: {successes: 3}}}]};
  assert.equal(validateActionDefinition(fumes).ok, true);
  const counted = repeatSave => ({...fumes, effects: [{...fumes.effects[0], metadata: {repeatSave}}]});
  for ( const [repeatSave, path] of [[{successes: 0}, "successes"], [{failures: 1.5}, "failures"], [{successes: "3"}, "successes"],
    [{failed: [{id: "x", type: "condition", conditionId: "petrified"}]}, "failed"], [{failures: 3, failed: {}}, "failed"]] ) {
    assert.deepEqual(validateActionDefinition(counted(repeatSave)).errors.map(entry => entry.path), [`effects.0.metadata.repeatSave.${path}`], path);
  }
  assert.deepEqual(validateActionDefinition(counted({failures: 3, failed: [{id: "x", type: "condition"}]})).errors.map(entry => entry.path),
    ["effects.0.metadata.repeatSave.failed.0.conditionId"], "its failed rows are effect rows");
  assert.deepEqual(validateActionDefinition({...fumes, effects: [{...fumes.effects[0], metadata: {holdsRests: []}}]}).errors.map(entry => entry.path),
    ["effects.0.metadata.holdsRests"]);
  const plan = planStagedActionResolution({id: "resolution:fumes", actorSystem: {resources: {action: {value: 1, max: 1}}, pools: []},
    action: {id: fumes.id, type: "action", name: fumes.label, system: {definition: fumes}}, source: {actorId: "actor-source"},
    targets: [{id: "orc", actorId: "actor-orc", tokenId: "token-orc", disposition: "enemy"}]});
  const request = plan.state.pendingRequests[0];
  const done = resumeStagedActionResolution({state: plan.state, response: {resolutionId: plan.state.id, requestId: request.id,
    type: RESOLUTION_REQUEST_TYPES.ROLL, value: {requestId: request.payload.rollRequest.id, resolutionId: plan.state.id,
      type: request.payload.rollRequest.type, natural: 3, total: 3}}});
  const repeat = done.state.mutationPlans.find(entry => entry.metadata?.repeatSave)?.metadata.repeatSave;
  assert.deepEqual([repeat.timing, repeat.ability, repeat.dc, repeat.successes, repeat.damage.length], ["turnStart", "fortitude", 13, 3, 1]);
});

test("a repeated save whose last failure gives nothing leaves its effects with no more saves (Contagion); one that persists gives its failures each time (Bestow Curse)", async () => {
  const {createFoundryAutomationDispatcher} = await import("../module/adapters/foundry-v14-automation-dispatcher.mjs");
  const run = async (repeatSave, outcomes) => {
    const ran = [];
    const coordinator = {resolveAuthorityAction: async ({resolved, onComplete}) => {
      const id = resolved.action.system.definition.id;
      ran.push(id.split(":")[1]);
      const saved = id.startsWith("action:repeat-save") ? outcomes.shift() : null;
      const state = {status: "completed", results: (saved == null) ? {} : {saveResolution: saved ? {successes: [{}], failures: []} : {successes: [], failures: [{}]}}};
      onComplete({state});
      return {ok: true, state};
    }};
    const automation = createFoundryAutomationDispatcher({game: {user: {id: "gm"}, users: {activeGM: {id: "gm"}}}, coordinator,
      resolveAction: async ({action}) => ({ok: true, action})});
    const held = {...effect("held", "action:hex", "s", repeatSave), statuses: new Set(["poisoned"]), disabled: false};
    const effects = [held];
    effects.get = id => effects.find(entry => entry.id === id);
    const actor = {id: "a", uuid: "Actor.a", items: [], statuses: new Set(["poisoned"]), effects,
      async updateEmbeddedDocuments(type, updates) {
        for ( const {_id, ...flat} of updates ) {
          effects.get(_id).flags.wildpath.repeatTally = flat["flags.wildpath.repeatTally"];
          if ( "flags.wildpath.conditionEffect.metadata.repeatSave" in flat ) effects.get(_id).flags.wildpath.conditionEffect.metadata.repeatSave = null;
        }
      },
      async deleteEmbeddedDocuments(type, ids) { effects.splice(0, effects.length, ...effects.filter(entry => !ids.includes(entry.id))); }};
    for ( let turn = outcomes.length + 1; turn; turn-- ) await automation.dispatch(`turn.${(repeatSave.timing === "turnEnd") ? "ended" : "started"}`, {actor});
    return [ran, effects.length];
  };
  const counted = {timing: "turnEnd", ability: "fortitude", dc: 15, successes: 3, failures: 3};
  assert.deepEqual(await run(counted, [false, false, false]), [["repeat-save", "repeat-save", "repeat-save"], 1], "three failures: it stays, never saved against again");
  assert.deepEqual((await run(counted, [true, true, true]))[1], 0, "three successes end it");
  const forced = [{id: "failed-1", type: "condition", conditionId: "prone"}];
  assert.deepEqual(await run({timing: "turnStart", ability: "wits", dc: 15, persists: true, failed: forced}, [true, false, false]).then(([ran, left]) => [ran.slice(0, 5), left]),
    [["repeat-save", "repeat-save", "repeat-failed", "repeat-save", "repeat-failed"], 1], "a success never ends it");
  const definition = failed => ({schemaVersion: 1, id: "action:x", label: "X", costs: {allOf: []}, targeting: {type: "single", required: true, count: 1},
    effects: [{id: "effect-1", type: "effect", name: "X", ruleElements: [], metadata: {repeatSave: failed}}]});
  assert.equal(validateActionDefinition(definition({timing: "turnStart", persists: true, failed: forced})).ok, true);
  assert.equal(validateActionDefinition(definition({timing: "turnStart", failed: forced})).ok, false, "failed needs failures or persists");
});

test("dispatches that overlap each roll their own repeated save: damage inside a turn's end, two unlinked creatures of one Actor", async () => {
  const {createFoundryAutomationDispatcher} = await import("../module/adapters/foundry-v14-automation-dispatcher.mjs");
  const rolled = [], done = new Map();
  let automation, burning = null;
  const coordinator = {resolveAuthorityAction: async ({resolutionId, resolved, onComplete}) => {
    // As the coordinator: an id it knows already answers with its first run's record.
    if ( done.has(resolutionId) ) return {ok: true, duplicate: true, state: done.get(resolutionId)};
    const saves = resolved.action.system.definition.id.startsWith("action:repeat-save");
    const state = {status: "completed", results: saves ? {saveResolution: {successes: [], failures: [{}]}} : {}};
    done.set(resolutionId, state);
    if ( saves ) rolled.push(resolutionId);
    await new Promise(resolve => setImmediate(resolve));
    if ( !saves && burning ) await automation.dispatch("damage.taken", {actor: burning, data: {damage: 3}});
    onComplete({state});
    return {ok: true, state};
  }};
  automation = createFoundryAutomationDispatcher({game: {user: {id: "gm"}, users: {activeGM: {id: "gm"}}}, coordinator,
    resolveAction: async ({action}) => ({ok: true, action})});
  const creature = (id, uuid, event) => {
    const effects = [{id: "trigger", name: "Burning", type: "effect", statuses: new Set(), disabled: false, system: {ruleElements: [{id: "t", type: "Trigger",
      data: {event, action: {schemaVersion: 1, id: "action:burn", label: "Burn", costs: {allOf: []}}}}]}},
    {...effect("laughing", "action:laughter", "Actor.mage", {timing: "turnEnd", onDamage: true, ability: "wits", dc: 15}), statuses: new Set(), disabled: false}];
    effects.get = key => effects.find(entry => entry.id === key);
    return {id, uuid, items: [], statuses: new Set(), effects, system: {resources: {}}, async deleteEmbeddedDocuments() {}, async updateEmbeddedDocuments() {}};
  };
  burning = creature("a", "Actor.a", "turn.ended");
  await automation.dispatch("turn.ended", {actor: burning});
  assert.equal(rolled.length, 2, "one for the damage, one for its turn's end");
  burning = null;
  rolled.length = 0;
  await Promise.all(["g1", "g2"].map(token => automation.dispatch("damage.taken",
    {actor: creature("goblin", `Scene.s.Token.${token}.Actor.goblin`, "damage.taken")})));
  assert.equal(rolled.length, 2, "each goblin rolls its own");
});
