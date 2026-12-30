import {test} from "node:test";
import assert from "node:assert/strict";
import {activeEffectViews, remainingOf} from "../module/helpers/effect-views.mjs";
import {setGlobals} from "./fixtures/restore-globals.mjs";
import {WILDPATH} from "../module/config.mjs";
import {readFileSync} from "node:fs";

const en = JSON.parse(readFileSync(new URL("../lang/en.json", import.meta.url), "utf8"));

test("a creature's condition icons explain themselves: rules summary, level and time left, then its custom effects", () => {
  const effects = [
    {id: "e1", system: {type: "exhaustion", level: 2}},
    {id: "e2", name: "Dodging", img: "dodge.svg", isTemporary: true, duration: {remaining: 1, label: "1 Round"},
      flags: {wildpath: {conditionEffect: {conditionId: "dodging"}}}},
    {id: "e3", system: {type: "prone"}, isTemporary: true, duration: {remaining: Infinity, label: "None"}},
    {id: "e4", name: "Sheet note", img: "note.svg"},
    {id: "e5", system: {type: "blinded"}, disabled: true}
  ];
  const views = activeEffectViews(effects, Object.values(WILDPATH.CONDITIONS));
  assert.deepEqual(views.map(view => [view.id, view.level, view.summary, view.remaining]), [
    ["prone", null, "WILDPATH.CONDITIONS.Summary.Prone", null],
    ["exhaustion", 2, "WILDPATH.CONDITIONS.Summary.Exhaustion", null],
    ["e2", null, null, "1 Round"]
  ], "an endless duration shows no time; a sheet-made effect and a disabled one are not shown");
  assert.equal(WILDPATH.CONDITIONS_2014.exhaustion.summary, "WILDPATH.CONDITIONS.Summary.Exhaustion2014");
  const text = key => key.split(".").reduce((node, part) => node[part], en);
  for ( const [id, condition] of Object.entries(WILDPATH.CONDITIONS_2014) ) {
    assert.equal(/on initiative/i.test(text(condition.summary)), false, `${id}: its 2014 rules have no initiative rule`);
  }
  assert.match(text(WILDPATH.CONDITIONS_2014.petrified.summary), /Poison damage/);
});

test("an effect with no time left stands until the turn it ends on: it says so, not \"Now\"", t => {
  setGlobals(t, {game: {i18n: {localize: key => key}}});
  const left = (remaining, label) => remainingOf({isTemporary: true, duration: {remaining, label}});
  assert.deepEqual([left(6, "6 sec"), left(0, "Now"), left(-492, "8 min, 12 sec ago"), left(Infinity, "None")],
    ["6 sec", "WILDPATH.CONDITIONS.LastRound", "WILDPATH.CONDITIONS.LastRound", null]);
});
