import {test} from "node:test";
import assert from "node:assert/strict";
import {
  ATTACK_OUTCOMES,
  ATTACK_RESOLVER_CODES,
  createAttackDefense,
  createAttackRoll,
  resolveAttackAgainstDefense,
  resolveAttackTargets
} from "../module/resolvers/attack-resolver.mjs";

test("AttackResolver treats a tie as a hit by default", () => {
  const result = resolveAttackAgainstDefense({
    roll: createAttackRoll({total: 15, die: 10}),
    defense: createAttackDefense({value: 15, slug: "ac"})
  });

  assert.equal(result.ok, true);
  assert.equal(result.code, ATTACK_RESOLVER_CODES.OK);
  assert.equal(result.outcome, ATTACK_OUTCOMES.HIT);
  assert.equal(result.hit, true);
  assert.equal(result.margin, 0);
});

test("AttackResolver can require exceeding the defense", () => {
  const result = resolveAttackAgainstDefense({
    roll: {total: 15, die: 10},
    defense: {value: 15},
    policy: {hitOnTie: false}
  });

  assert.equal(result.ok, true);
  assert.equal(result.outcome, ATTACK_OUTCOMES.MISS);
  assert.equal(result.hit, false);
});

test("natural critical hit can hit even below defense", () => {
  const result = resolveAttackAgainstDefense({
    roll: {total: 12, die: 20},
    defense: {value: 30}
  });

  assert.equal(result.ok, true);
  assert.equal(result.outcome, ATTACK_OUTCOMES.CRITICAL_HIT);
  assert.equal(result.hit, true);
  assert.equal(result.critical, true);
  assert.equal(result.margin, -18);
});

test("a critical hit made a normal one (Guardian Emblem's notCritical) still hits, from the d20 or the target's state", () => {
  const normal = {total: 12, die: 20, metadata: {notCritical: true}};
  const result = resolveAttackAgainstDefense({roll: normal, defense: {value: 30}});
  assert.deepEqual([result.outcome, result.hit, result.critical], [ATTACK_OUTCOMES.HIT, true, false], "a natural 20 still hits");
  const paralyzed = {target: {id: "held", defenses: {ac: {value: 10}}}, selected: true, overrides: [{type: "critical-on-hit"}]};
  assert.equal(resolveAttackTargets({roll: {total: 15, die: 15}, targetContexts: [paralyzed]}).results[0].outcome, ATTACK_OUTCOMES.CRITICAL_HIT);
  assert.equal(resolveAttackTargets({roll: {total: 15, die: 15, metadata: {notCritical: true}}, targetContexts: [paralyzed]}).results[0].outcome,
    ATTACK_OUTCOMES.HIT);
});

test("automatic-miss: a natural 20, or a roll made a hit, misses that target", () => {
  const safe = {target: {id: "safe", defenses: {ac: {value: 5}}}, selected: true, overrides: [{type: "automatic-miss"}]};
  for ( const roll of [{total: 30, die: 20}, {total: 12, die: 3, metadata: {forcedHit: true}}] ) {
    const {results: [result], hits} = resolveAttackTargets({roll, targetContexts: [safe]});
    assert.deepEqual([result.outcome, result.hit, result.critical, hits.length], [ATTACK_OUTCOMES.MISS, false, false, 0]);
  }
});

test("natural critical miss can miss even above defense", () => {
  const result = resolveAttackAgainstDefense({
    roll: {total: 40, die: 1},
    defense: {value: 10}
  });

  assert.equal(result.ok, true);
  assert.equal(result.outcome, ATTACK_OUTCOMES.CRITICAL_MISS);
  assert.equal(result.hit, false);
  assert.equal(result.critical, true);
  assert.equal(result.margin, 30);
});

test("AttackResolver reports malformed attack inputs without throwing", () => {
  const missingRoll = resolveAttackAgainstDefense({
    roll: {die: 14},
    defense: {value: 15}
  });
  const missingDefense = resolveAttackAgainstDefense({
    roll: {total: 16, die: 11},
    defense: {}
  });

  assert.equal(missingRoll.ok, false);
  assert.equal(missingRoll.code, ATTACK_RESOLVER_CODES.MISSING_ATTACK_TOTAL);
  assert.equal(missingDefense.ok, false);
  assert.equal(missingDefense.code, ATTACK_RESOLVER_CODES.MISSING_DEFENSE);
});

test("AttackResolver resolves selected target contexts against per-target defenses", () => {
  const result = resolveAttackTargets({
    roll: {total: 17, die: 12},
    targetContexts: [
      {
        target: {id: "orc", actor: {id: "actor-orc"}, defenses: {ac: {value: 14}}},
        selected: true
      },
      {
        target: {id: "knight", actor: {id: "actor-knight"}, defenses: {ac: {value: 19}}},
        selected: true
      }
    ]
  });

  assert.equal(result.ok, true);
  assert.equal(result.code, ATTACK_RESOLVER_CODES.OK);
  assert.deepEqual(result.hits.map(hit => hit.target.id), ["orc"]);
  assert.deepEqual(result.misses.map(miss => miss.target.id), ["knight"]);
  assert.equal(result.failures.length, 0);
});

test("AttackResolver records skipped target contexts without treating them as failures", () => {
  const result = resolveAttackTargets({
    roll: {total: 18, die: 13},
    targetContexts: [
      {
        target: {id: "selected", defense: {value: 15}},
        selected: true
      },
      {
        target: {id: "excluded", defense: {value: 15}},
        selected: false,
        excluded: true,
        resolutionState: "excluded"
      }
    ]
  });

  assert.equal(result.ok, true);
  assert.equal(result.results.length, 2);
  assert.deepEqual(result.hits.map(hit => hit.target.id), ["selected"]);
  assert.deepEqual(result.skipped.map(skip => skip.target.id), ["excluded"]);
});

test("AttackResolver reports no attackable targets when all contexts are excluded", () => {
  const result = resolveAttackTargets({
    roll: {total: 18, die: 13},
    targetContexts: [
      {
        target: {id: "excluded", defense: {value: 15}},
        selected: false,
        excluded: true
      }
    ]
  });

  assert.equal(result.ok, false);
  assert.equal(result.code, ATTACK_RESOLVER_CODES.NO_ATTACKABLE_TARGETS);
  assert.equal(result.skipped.length, 1);
});

test("AttackResolver preserves target failures while resolving other targets", () => {
  const result = resolveAttackTargets({
    roll: {total: 18, die: 13},
    targetContexts: [
      {target: {id: "armored", defense: {value: 20}}, selected: true},
      {target: {id: "unknown"}, selected: true}
    ]
  });

  assert.equal(result.ok, false);
  assert.equal(result.code, ATTACK_RESOLVER_CODES.MISSING_DEFENSE);
  assert.deepEqual(result.misses.map(miss => miss.target.id), ["armored"]);
  assert.deepEqual(result.failures.map(failure => failure.target.id), ["unknown"]);
});

test("a bonus against one target only (high ground) changes that target's total, not the natural die; its cover its AC", async () => {
  const target = (id, ac, overrides=[]) => ({target: {id, defenses: {ac: {value: ac}}}, selected: true, overrides});
  const result = resolveAttackTargets({roll: {total: 13, die: 10}, targetContexts: [
    target("below", 15, [{type: "attack-bonus", value: 2}]), target("above", 13, [{type: "attack-bonus", value: -2}]), target("level", 13)]});
  assert.deepEqual(result.results.map(entry => [entry.target.id, entry.hit]), [["below", true], ["above", false], ["level", true]]);
  const natural = resolveAttackTargets({roll: {total: 21, die: 20}, targetContexts: [target("above", 30, [{type: "attack-bonus", value: -2}])]});
  assert.equal(natural.results[0].outcome, ATTACK_OUTCOMES.CRITICAL_HIT, "a natural 20 still hits");
  // A bonus to one target's defense (its cover) raises the AC the roll is judged against; the total stays as rolled.
  const covered = resolveAttackTargets({roll: {total: 16, die: 12}, targetContexts: [target("half", 15, [{type: "defense-bonus", value: 2}]),
    target("open", 15)]});
  assert.deepEqual(covered.results.map(entry => [entry.target.id, entry.hit, entry.roll.total, entry.defense.value]),
    [["half", false, 16, 17], ["open", true, 16, 15]]);
  const {highGroundBonus} = await import("../module/resolvers/foundry-multiplayer-runtime.mjs");
  assert.deepEqual([[10, 0], [8, 0], [5, 0], [0, 10], [0, 7]].map(([from, to]) => highGroundBonus(from, to)), [2, 2, 0, -2, 0]);
});
