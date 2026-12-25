import {test} from "node:test";
import assert from "node:assert/strict";
import {inSunlight, sunlightContext} from "../module/adapters/foundry-v14-sunlight.mjs";

/** A 100-px, 5-ft grid Scene with these lights and Tokens; the hero stands at 1000,1000 (center 1050,1050). */
function scene({flags={}, lights=[], tokens=[]}={}) {
  const world = {flags, grid: {size: 100, distance: 5}, lights, tokens: []};
  const hero = {id: "hero", x: 1000, y: 1000, width: 1, height: 1, elevation: 0, parent: world};
  world.tokens = [hero, ...tokens.map(token => ({...token, parent: world}))];
  return hero;
}
const sun = {flags: {wildpath: {sunlight: true}}};

test("sunlight: a sunlit Scene, or a light tagged as sunlight that reaches the creature", () => {
  assert.equal(inSunlight(scene()), false, "night, no lights");
  assert.equal(inSunlight(scene({flags: sun.flags})), true, "a Scene tagged as sunlit");
  const daylight = {...sun, x: 1250, y: 1050, config: {bright: 60, dim: 120}};
  assert.equal(inSunlight(scene({lights: [daylight]})), true, "a Daylight light 40 ft away, 60 ft bright");
  assert.equal(inSunlight(scene({lights: [{...daylight, x: 3500}]})), false, "out of its reach");
  assert.equal(inSunlight(scene({lights: [{...daylight, flags: {}}]})), false, "a torch is not sunlight");
  assert.equal(inSunlight(scene({lights: [{...daylight, hidden: true}]})), false, "a light switched off");
  const carrier = {...sun, id: "cleric", x: 1100, y: 1000, width: 1, height: 1, light: {bright: 10, dim: 0}};
  assert.equal(inSunlight(scene({tokens: [carrier]})), true, "a Token whose light is sunlight");
  assert.deepEqual(sunlightContext(scene({flags: sun.flags})), {inSunlight: true, inBrightLight: true}, "sunlight is Bright Light");
  assert.deepEqual(sunlightContext(null), {});
});

test("sunlight on the viewed Scene is Foundry's own light test, walls included", () => {
  const blocked = {...sun, x: 1250, y: 1050, config: {bright: 60}, object: {lightSource: {active: true, testPoint: () => false}}};
  const hero = scene({lights: [blocked]});
  assert.equal(inSunlight(hero, {canvas: {scene: hero.parent}}), false, "a wall blocks it");
  assert.equal(inSunlight(hero, {canvas: {scene: {}}}), true, "off the viewed Scene, its radius decides");
});

test("the light a creature stands in: light, darkness or magical Darkness, on and off the viewed Scene", async () => {
  const {lightAt} = await import("../module/adapters/foundry-v14-sunlight.mjs");
  const lit = hero => Object.assign(hero.parent, {tokenVision: true}) && hero;
  const unseeing = scene();
  unseeing.parent.tokenVision = false;
  assert.equal(lightAt(unseeing), "light", "a Scene without Token vision is all light");
  assert.equal(lightAt(lit(scene())), "dark", "night, no lights");
  assert.equal(lightAt(lit(scene({lights: [{x: 1250, y: 1050, config: {bright: 20, dim: 40}}]}))), "light", "a torch's radius");
  const darkness = {x: 1050, y: 1050, config: {bright: 15, negative: true}};
  assert.equal(lightAt(lit(scene({lights: [darkness, {x: 1250, y: 1050, config: {bright: 60}}]}))), "magicalDarkness",
    "a Darkness spell (a negative light) beats a light");
  const day = lit(scene());
  day.parent.environment = {globalLight: {enabled: true}};
  assert.equal(lightAt(day), "light", "global illumination");
  const hero = lit(scene());
  const effects = (darkness, light) => ({scene: hero.parent, effects: {testInsideDarkness: () => darkness, testInsideLight: () => light}});
  assert.deepEqual([lightAt(hero, {canvas: effects(true, true)}), lightAt(hero, {canvas: effects(false, true)}),
    lightAt(hero, {canvas: effects(false, false)})], ["magicalDarkness", "light", "dark"], "the viewed Scene: Foundry's sources decide");
});

test("unseen in the dark: Darkvision sees darkness, Devil's Sight and Truesight magical Darkness, and Invisible stays one source", async () => {
  const {attackSight} = await import("../module/adapters/foundry-v14-senses.mjs");
  const {obscured} = await import("../module/helpers/senses.mjs");
  const creature = (senses={}, statuses=[]) => ({statuses: new Set(statuses), system: {senses}});
  assert.equal(obscured(creature(), {observedLight: "dark"}), true);
  assert.equal(obscured(creature({darkvision: 60}), {observedLight: "dark", distance: 30}), false);
  assert.equal(obscured(creature({darkvision: 60}), {observedLight: "magicalDarkness", distance: 30}), true, "Darkvision can't see magical Darkness");
  assert.equal(obscured(creature({devilsSight: 120}), {observedLight: "magicalDarkness", distance: 30}), false);
  assert.equal(obscured(creature({darkvision: 60}), {observerLight: "magicalDarkness", distance: 30}), true, "inside it, it sees nothing out");
  assert.equal(obscured(creature({blindsight: 10}), {observedLight: "magicalDarkness", distance: 10}), false, "Blindsight ignores light");
  assert.equal(obscured(creature({truesight: 120, darkvision: 60}), {observedLight: "heavilyObscured", distance: 10}), true,
    "fog: no sight sees in");
  assert.equal(obscured(creature({tremorsense: 30}), {observerLight: "heavilyObscured", distance: 10}), false, "Tremorsense feels through it");
  // A target in a Darkness spell; the attacker in torchlight beside it.
  const at = (x, lights) => {
    const hero = scene({lights});
    Object.assign(hero.parent, {tokenVision: true});
    return Object.assign(hero, {x});
  };
  const darkness = {x: 1550, y: 1050, config: {bright: 15, negative: true}};
  const torch = {x: 1050, y: 1050, config: {bright: 20}};
  const attackerToken = at(1000, [darkness, torch]);
  const targetToken = {...attackerToken, id: "foe", x: 1500};
  const sight = (attacker, target) => attackSight({attacker, target, attackerToken, targetToken, distance: 25});
  assert.deepEqual(sight(creature({darkvision: 60}), creature()), {seesTarget: false, seenByTarget: false, targetHidden: true, attackerHidden: true},
    "neither sees the other: Disadvantage and Advantage, which cancel");
  assert.deepEqual(sight(creature({devilsSight: 120}), creature()), {seesTarget: true, seenByTarget: false, targetHidden: false, attackerHidden: true});
  assert.deepEqual(sight(creature({darkvision: 60}), creature({}, ["invisible"])).targetHidden, false,
    "an Invisible target is unseen by Invisible's own rule, not again by the dark");
});

test("Bright Light (Light Sensitivity): a light's bright radius, not its dim one; bright global light; never magical Darkness", async () => {
  const {inBrightLight} = await import("../module/adapters/foundry-v14-sunlight.mjs");
  const lit = hero => Object.assign(hero.parent, {tokenVision: true}) && hero;
  const torch = {x: 1550, y: 1050, config: {bright: 20, dim: 40}};
  assert.equal(inBrightLight(lit(scene())), false, "dark");
  assert.equal(inBrightLight(lit(scene({lights: [{...torch, x: 1150}]}))), true, "5 ft from a torch: its 20 ft bright");
  assert.equal(inBrightLight(lit(scene({lights: [torch]}))), false, "25 ft away: only its dim light");
  const global = lit(scene());
  global.parent.environment = {globalLight: {enabled: true, bright: false}};
  assert.equal(inBrightLight(global), false, "dim global illumination");
  global.parent.environment.globalLight.bright = true;
  assert.equal(inBrightLight(global), true, "bright global illumination");
  const dark = lit(scene({lights: [{...torch, x: 1150}, {x: 1050, y: 1050, config: {bright: 15, negative: true}}]}));
  assert.equal(inBrightLight(dark), false, "inside magical Darkness");
  const rendered = lit(scene({lights: [{...torch, x: 1150, object: {lightSource: {active: true, testPoint: () => true}}},
    {...torch, object: {lightSource: {active: true, testPoint: () => true}}}]}));
  const canvas = {scene: rendered.parent};
  assert.equal(inBrightLight(rendered, {canvas}), true, "on the viewed Scene: Foundry's test, then the bright radius");
  rendered.parent.lights.shift();
  assert.equal(inBrightLight(rendered, {canvas}), false, "a light that reaches it only dimly");
});

test("a Token mid-move stands where it was moved to (its source), not on the frame V14 animates onto its document", async () => {
  const {inBrightLight, lightAt} = await import("../module/adapters/foundry-v14-sunlight.mjs");
  // Moved from 1000 into a torch's bright light at 3000; the animation has only just begun, so the document still says 1000.
  const moving = scene({lights: [{x: 3050, y: 1050, config: {bright: 20, dim: 40}}]});
  Object.assign(moving.parent, {tokenVision: true});
  moving._source = {x: 3000, y: 1000, width: 1, height: 1, elevation: 0};
  assert.equal(inBrightLight(moving), true, "into the light");
  const leaving = scene({lights: [{x: 1050, y: 1050, config: {bright: 20, dim: 40}}]});
  Object.assign(leaving.parent, {tokenVision: true});
  leaving._source = {x: 3000, y: 1000, width: 1, height: 1, elevation: 0};
  assert.equal(inBrightLight(leaving), false, "out of it");
  // On the viewed Scene, Foundry's own center (its hex shapes) of the source position is the point tested.
  const seen = [];
  leaving.getCenterPoint = ({x, y}) => ({x: x + 50, y: y + 50, elevation: 0});
  lightAt(leaving, {canvas: {scene: leaving.parent, effects: {testInsideDarkness: point => !seen.push(point.x), testInsideLight: () => true}}});
  assert.deepEqual(seen, [3050]);
  // Its own torch moved with it, though Foundry's drawn source (and its light test) is still on the old square.
  const bearer = scene();
  Object.assign(bearer.parent, {tokenVision: true});
  Object.assign(bearer, {_source: {x: 3000, y: 1000, width: 1, height: 1, elevation: 0}, light: {bright: 20, dim: 40},
    object: {light: {active: true, testPoint: () => false}}});
  const viewed = {scene: bearer.parent, effects: {testInsideDarkness: () => false, testInsideLight: () => false}};
  assert.equal(inBrightLight(bearer, {canvas: viewed}), true, "its own torch's bright light");
  assert.equal(lightAt(bearer, {canvas: viewed}), "light", "its own torch's light");
  bearer.light = {bright: 0, dim: 0};
  assert.equal(lightAt(bearer, {canvas: viewed}), "dark", "no light of its own");
});

test("how obscured a creature's place is: darkness heavily, Dim Light or fog the GM tags lightly, Bright Light not (Q59, Q60)", async () => {
  const {obscurityAt} = await import("../module/adapters/foundry-v14-senses.mjs");
  const lit = hero => Object.assign(hero.parent, {tokenVision: true}) && hero;
  const unseeing = hero => Object.assign(hero.parent, {tokenVision: false}) && hero;
  assert.equal(obscurityAt(unseeing(scene())), null, "a Scene without Token vision is all Bright Light (Q60)");
  assert.equal(obscurityAt(unseeing(scene({flags: {wildpath: {environment: {lightlyObscured: true}}}}))), "lightly",
    "fog the GM tags, even in Bright Light");
  assert.equal(obscurityAt(lit(scene())), "heavily", "darkness");
  assert.equal(obscurityAt(lit(scene({lights: [{x: 1250, y: 1050, config: {bright: 5, dim: 40}}]}))), "lightly", "a torch's Dim Light");
  assert.equal(obscurityAt(lit(scene({lights: [{x: 1250, y: 1050, config: {bright: 20, dim: 40}}]}))), null, "its Bright Light");
  assert.equal(obscurityAt(lit(scene({lights: [{x: 1050, y: 1050, config: {bright: 15, negative: true}}]}))), "heavily", "magical Darkness");
  assert.equal(obscurityAt(null), null);
});

test("a creature's GrantLight that is sunlight puts itself and those it reaches in sunlight, unless its Token's own light is wider", async () => {
  const {brightestLight} = await import("../module/helpers/senses.mjs");
  const {evaluateRuleElement} = await import("../module/helpers/rule-elements.mjs");
  const grant = data => evaluateRuleElement({schemaVersion: 1, id: "lamp", type: "GrantLight", data});
  const light = brightestLight(grant({bright: 10, dim: 20, sunlight: true}).contributions.lights);
  assert.deepEqual(light, {bright: 10, dim: 20, sunlight: true});
  assert.deepEqual(brightestLight([{bright: 10, dim: 20}]), {bright: 10, dim: 20}, "an ordinary light says nothing");
  assert.equal(grant({bright: 10, sunlight: "yes"}).ok, false);
  const scene = {grid: {size: 100, distance: 5}, walls: [], lights: []};
  const token = (id, x, extra={}) => ({id, x, y: 0, width: 1, height: 1, parent: scene, light: {bright: 0, dim: 0}, ...extra});
  const bearer = token("bearer", 0, {light: {bright: 10, dim: 20}, actor: {system: {light}}});
  const [near, far] = [token("near", 300), token("far", 1500)];
  scene.tokens = [bearer, near, far];
  assert.deepEqual([bearer, near, far].map(entry => inSunlight(entry, {canvas: undefined})), [true, true, false]);
  bearer.light = {bright: 20, dim: 40};
  assert.deepEqual([bearer, near].map(entry => inSunlight(entry, {canvas: undefined})), [false, false], "the Token's own wider light is not the lamp's");
});
