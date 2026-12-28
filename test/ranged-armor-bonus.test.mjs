import {test} from "node:test";
import assert from "node:assert/strict";
import {resolveActorDefense} from "../module/helpers/combat-statistics.mjs";
import {modifiersFromRuleElements} from "../module/helpers/rule-elements.mjs";
import {foundryActionOdds, redirectCandidates} from "../module/resolvers/foundry-multiplayer-runtime.mjs";
import {rangedArmorBonus} from "../scripts/content/dnd5e-to-wildpath.mjs";
import {lintsOf} from "../scripts/content/authored-lints.mjs";
import {completed, counterattackFixture, declaredRecord, syntheticRuntimeFixture} from "./fixtures/action-runtime.mjs";
import {assertReads} from "./fixtures/converter-reads.mjs";
import {srdItem} from "./fixtures/packed.mjs";

// An Arrow-Catching Shield: +2 AC, and +2 more against ranged attack rolls.
const {ruleElements} = srdItem("arrow-catching-shield-8b650ud4jpni0000.json").system;

/** `actor` wields the shield: its defenses are read from the shipped rules, as the real Actor's getStatistic does. */
function wieldsShield(actor) {
  const own = actor.getStatistic;
  actor.getStatistic = function(domains, options={}) {
    const list = [domains].flat();
    if ( !list.includes("defense.ac") ) return own.call(this, domains, options);
    const {modifiers} = modifiersFromRuleElements({ruleElements, domain: "defense.ac", context: {tags: options.tags ?? []}});
    return {totalModifier: modifiers.reduce((total, modifier) => total + modifier.value, 0)};
  };
  return actor;
}
const bow = definition => Object.assign(definition, {attack: {...definition.attack, type: "ranged"},
  range: {type: "ranged", normal: {value: 80, unit: "ft"}}});

test("a shield's bonus against ranged attacks raises the AC a bow meets, not a sword's or the sheet's; the shown odds say the same", async t => {
  for ( const [ranged, ac] of [[false, 16], [true, 18]] ) {
    const {game, intent, action, sourceActor, sourceToken, targetActor, targetToken} = syntheticRuntimeFixture(t);
    wieldsShield(targetActor);
    if ( ranged ) bow(action.system.definition);
    assert.equal(resolveActorDefense(targetActor).value, 16, "the sheet's AC: 14 and the shield");
    const [odds] = foundryActionOdds({actor: sourceActor, action, sourceToken, targetTokens: [targetToken], user: {isGM: true}, game});
    assert.equal(odds.defense, ac);
    // A 13 and its +4: 17 hits AC 16, not AC 18.
    const record = await declaredRecord(game, intent, {rolls: [{total: 17, natural: 13}]});
    assert.equal(record.state.status, "completed", JSON.stringify(record.state.errors).slice(0, 1500));
    assert.equal(targetActor.system.resources.health.value < 20, !ranged, ranged ? "missed" : "hit");
  }
});

test("a reaction's attack meets the same AC: a ranged one the shield's +2, a melee one not", async t => {
  for ( const [ranged, health] of [[false, 17], [true, 20]] ) {
    // The creature hit answers with 3 damage: a 17 hits AC 16, not AC 18.
    const {sourceActor, holder, gm, player, intent, offers} = counterattackFixture(t, {gmQueue: [{natural: 17, total: 17}]});
    sourceActor.system.defenses.ac.value = 14;
    wieldsShield(sourceActor);
    if ( ranged ) bow(holder.items[0].system.definition);
    await completed({player, gm}, intent);
    assert.equal(offers.length, 1);
    assert.equal(sourceActor.system.resources.health.value, health);
  }
});

test("a creature an attack is redirected to has its own bonus against that attack", t => {
  const {scene, game, targetActor} = syntheticRuntimeFixture(t);
  wieldsShield(targetActor);
  const ac = tags => redirectCandidates(scene, game, {}, {tokenIds: ["target-token"], coverFrom: {tokenId: "source-token", tags}})[0].ac;
  assert.deepEqual([ac(["melee"]), ac(["ranged"])], [16, 18]);
});

test("the shipped shield, its reader and the lint", () => {
  assert.deepEqual(ruleElements.filter(rule => rule.predicate).map(rule => [rule.predicate, rule.data.domains, rule.data.value]),
    [[{tagsAny: ["ranged"]}, ["defense.ac"], 2]]);
  assertReads(rangedArmorBonus, {
    reads: [{text: "You gain a +2 bonus to Armor Class against ranged attack rolls while you wield this Shield.", expected: 2},
      {text: "You gain a +1 bonus to AC against ranged attacks while you wield this shield.", expected: 1}],
    misses: [{text: "You gain a +2 bonus to Armor Class while you wield this Shield."},
      {text: "You have a +2 bonus to AC against ranged attacks until the start of your next turn."}]});
  const says = tag => lintsOf([{type: "gear", system: {ruleElements: [{...ruleElements.find(rule => rule.predicate), predicate: {tagsAny: [tag]}}]}}]);
  assert.deepEqual(says("ranged"), []);
  assert.equal(says("spell-attack").length, 1, "no attack has this tag where its rules are read");
});
