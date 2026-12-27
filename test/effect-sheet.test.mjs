import {test} from "node:test";
import assert from "node:assert/strict";

// Only the globals needed to import the real effect sheet; the base offers the listed conditions, as Foundry's does.
class ActiveEffectConfig {
  static PARTS = {details: {}, footer: {}};
  static TABS = {sheet: {tabs: []}};
  async _preparePartContext(partId) {
    return (partId === "details") ? {statuses: [{value: "prone", label: "Prone"}, {value: "stunned", label: "Stunned"}]} : {};
  }
}
globalThis.foundry = {applications: {sheets: {ActiveEffectConfig}}, utils: {}};
const {WildPathEffectSheet} = await import("../module/applications/effect-sheet.mjs");

test("an effect's window offers its own status, so saving it keeps the status; a listed condition is offered once", async () => {
  const sheet = Object.assign(new WildPathEffectSheet(), {document: {name: "Rage", toObject: () => ({statuses: ["raging", "prone"]})}});
  assert.deepEqual((await sheet._preparePartContext("details", {})).statuses,
    [{value: "prone", label: "Prone"}, {value: "stunned", label: "Stunned"}, {value: "raging", label: "Rage"}]);
});
