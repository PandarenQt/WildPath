import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {areaPlacementHint} from "../module/adapters/foundry-v14-area-placement.mjs";

const lang = JSON.parse(readFileSync(new URL("../lang/en.json", import.meta.url), "utf8"));
const hint = shape => areaPlacementHint({area: {shape}});

test("a wall's placement hint says where it starts, not a corner on the caster's edge (live round 11, WI1-7)", () => {
  assert.equal(hint("wall"), "WILDPATH.AREA.PlaceWall");
  assert.equal(hint("cone"), "WILDPATH.AREA.PlaceFromEdge");
  assert.equal(hint("line"), "WILDPATH.AREA.PlaceFromEdge");
  assert.equal(hint("radial"), "WILDPATH.AREA.PlaceRadial");
  assert.equal(hint("cube"), "WILDPATH.AREA.PlaceRadial");
  for ( const shape of ["wall", "cone", "radial"] ) {
    const text = lang.WILDPATH.AREA[hint(shape).split(".").pop()];
    assert.equal(typeof text, "string", `${shape}'s hint is in lang/en.json`);
  }
  assert.doesNotMatch(lang.WILDPATH.AREA.PlaceWall, /Token's edge/);
});
