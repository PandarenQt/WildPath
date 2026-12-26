import {test} from "node:test";
import assert from "node:assert/strict";

test("the last change decides: a fight starting while the page is still being drawn takes it away", async () => {
  const drawn = [];
  class ApplicationV2 {
    rendered = false;
    async render() { await new Promise(resolve => setTimeout(resolve, 100)); this.rendered = true; drawn.push("shown"); }
    async close() { this.rendered = false; drawn.push("hidden"); }
  }
  globalThis.foundry = {applications: {api: {ApplicationV2, HandlebarsApplicationMixin: Base => Base}}};
  globalThis.canvas = {scene: {name: "Camp", flags: {wildpath: {landing: {enabled: true}}}}, tokens: {controlled: []}};
  globalThis.game = {combat: null};
  const {refreshLandingPage} = await import("../module/applications/landing-page.mjs");
  refreshLandingPage();
  await new Promise(resolve => setTimeout(resolve, 80));
  game.combat = {started: true};
  refreshLandingPage();
  await new Promise(resolve => setTimeout(resolve, 250));
  assert.deepEqual(drawn, ["shown", "hidden"]);
});
