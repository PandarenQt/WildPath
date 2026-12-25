from lib_ import sub
sub('module/adapters/foundry-v14-senses.mts','''/**
 * What an Action's `requires` reads of where its Token stands''','''/** `attack.longRange`: whether an attack `distance` feet away is beyond its Action's normal range (up to its long one). */
export function longRangeContext(definition: {range?: {type?: string | null; normal?: unknown; long?: unknown} | null} | null | undefined, distance: number | null): {longRange?: true} {
  const feet = (range: unknown) => Number((range as {value?: unknown} | null | undefined)?.value) || 0;
  const {type, normal, long} = definition?.range ?? {};
  return ((type === "ranged") && (distance !== null) && (feet(long) > feet(normal)) && (distance > feet(normal))) ? {longRange: true} : {};
}

/**
 * What an Action's `requires` reads of where its Token stands''')
s='module/adapters/foundry-v14-reaction-services.mts'
sub(s,'import {attackSight, closeCombatContext, targetFacts}','import {attackSight, closeCombatContext, longRangeContext, targetFacts}')
sub(s,'''      footprints: {[target.id]: (targetFootprint as {footprint?: unknown}).footprint}}),
''','''      footprints: {[target.id]: (targetFootprint as {footprint?: unknown}).footprint}}),
    ...longRangeContext(definition as Parameters<typeof longRangeContext>[0], distance),
''')
r='module/resolvers/foundry-multiplayer-runtime.mjs'
sub(r,'import {attackSight, closeCombatContext, conditionImmunityFacts, ineligibleTarget,','import {attackSight, closeCombatContext, conditionImmunityFacts, ineligibleTarget, longRangeContext,')
sub(r,'closeCombatContext(sourceToken, {item: action, definition, counts}));','closeCombatContext(sourceToken, {item: action, definition, counts}),\n    longRangeContext(definition, context.attack.distance ?? null));')
a='module/documents/actor.mjs'
sub(a,'id: "close-combat", name: "Close Combat"}}];','id: "close-combat", name: "Close Combat"}},\n    {ruleElements: [LONG_RANGE], source: {type: "rule", uuid: null, id: "long-range", name: "Long Range"}}];')
sub(a,'''  {not: {equals: {path: "attack.enemyNearIgnored", value: true}}}]}});
''','''  {not: {equals: {path: "attack.enemyNearIgnored", value: true}}}]}});

/**
 * 2024 Range: Disadvantage on an attack roll beyond the attack's normal range (`attack.longRange`:
 * adapters/foundry-v14-senses.mts). A rule lifts it as any Disadvantage, by its id (`no-disadvantage`, `disadvantage.id`).
 */
export const LONG_RANGE = Object.freeze({schemaVersion: 1, id: "long-range", type: "RollMode", data: {mode: "disadvantage", domains: ["attack"]},
  predicate: {equals: {path: "attack.longRange", value: true}}});
''')
sub('scripts/content/authored-check.mjs','"attack.(firstTurn|movedToward|','"attack.(firstTurn|longRange|movedToward|')
c='scripts/content/dnd5e-to-wildpath.mjs'
sub(c,'''Their long range
  // part lifts a penalty WildPath doesn't impose.
''','''Sharpshooter's
  // "Attacking at long range doesn't impose Disadvantage" lifts that Disadvantage by its id (`long-range`).
''')
sub(c,'''...closeCombatLift(document, "sharpshooter", ["weapon", "ranged"])],''','''...closeCombatLift(document, "sharpshooter", ["weapon", "ranged"]),
  ...(/long range doesn[’']t impose Disadvantage/iu.test(plainText(document)) ? [{schemaVersion: 1, id: "sharpshooter-long-range", type: "RollOutcome",
    predicate: {all: [{tagsAll: ["weapon", "ranged"]}, {equals: {path: "disadvantage.id", value: "long-range"}}]},
    data: {domains: ["attack"], outcome: "no-disadvantage"}}] : [])],''')
sub('test/dnd5e-converter.test.mjs','''    [["sharpshooter-close-combat", 1, ["weapon", "ranged"]]]);
''','''    [["sharpshooter-close-combat", 1, ["weapon", "ranged"]]]);
  assert.deepEqual(rules(feat("sharpshooter", "Sharpshooter", "<p>Shooting at long range doesn't impose Disadvantage.</p>"))
    .filter(rule => rule.type === "RollOutcome").map(rule => [rule.id, rule.data.outcome, rule.predicate.all[1].equals.value]),
  [["sharpshooter-long-range", "no-disadvantage", "long-range"]]);
''')
t='test/foundry-action-runtime.test.mjs'
sub(t,'const {default: WildPathActor, CLOSE_COMBAT} =','const {default: WildPathActor, CLOSE_COMBAT, LONG_RANGE} =')
sub(t,'''test("rays (repeatable attacks): each creature's roll-mode sources by its Token,''','''test("2024 Range: an attack beyond its normal range has Disadvantage, which a rule lifts by its id", async () => {
  const shot = {...meleeStrikeDefinition(), id: "action:runtime-shot", attack: {type: "ranged", statistic: "weapon", defenseKey: "ac"},
    range: {type: "ranged", normal: {value: 20, unit: "ft"}, long: {value: 60, unit: "ft"}}, tags: ["weapon"]};
  const at = async (i, own={}) => (await plannedWithConditions(shot, {attacker: [[LONG_RANGE]], offset: {i, j: 0}, ...own})).state.rollRequests[0].rollMode;
  assert.equal(await at(4), "normal", "20 ft");
  assert.equal(await at(5), "disadvantage", "25 ft");
  const lift = {prepareSource: actor => { actor.getRollOutcomes = (_domains, {context={}}={}) => ((context.disadvantage?.id === "long-range")
    ? [{outcome: "no-disadvantage"}] : []); }};
  assert.equal(await at(5, lift), "normal");
});

test("rays (repeatable attacks): each creature's roll-mode sources by its Token,''')
d='docs/architecture/rule-elements.md'
sub(d,'''  (`close-combat`, `unseen.target`, `untrained-armor`). Limits: neither outcome reaches a mode a reaction adds later
  (`rider.addRollMode`), nor checks and saves; an attack at long range has no Disadvantage to lift, as none is applied.''','''  (`close-combat`, `long-range`, `unseen.target`, `untrained-armor`). Limits: neither outcome reaches a mode a reaction
  adds later (`rider.addRollMode`), nor checks and saves.''')
sub(d,'''- `attack.attackerAllies` (2026-11-21)''','''- `attack.longRange` (2026-12-25): the target is beyond the Action's normal range, within its long one (`longRangeContext`,
  an Action's own and a reaction's attack). Every creature has a Disadvantage on `attack` while it holds (`long-range`,
  documents/actor.mjs), which 2024 Sharpshooter's `no-disadvantage` lifts by that id.
- `attack.attackerAllies` (2026-11-21)''')
sub('docs/architecture/dying-and-death.md','''dying rules: further damage or failures change nothing.
''','''dying rules: further damage or failures change nothing.

When its last Dead condition ends (a revival's Action, or the GM removing it), `onDeadEnded` starts its death saves over
and its Combatants are defeated no longer. Three failures count as death only at 0 health, so a creature healed by the
Action that ends its Dead wakes and can drop again.
''')
