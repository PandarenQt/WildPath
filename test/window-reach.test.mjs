import assert from "node:assert/strict";
import {readFileSync, readdirSync} from "node:fs";
import test from "node:test";

const read = path => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const files = (dir, end) => readdirSync(new URL(`../${dir}`, import.meta.url), {recursive: true}).map(file => `${dir}/${file}`.replaceAll("\\", "/")).filter(file => file.endsWith(end));

test("no template links within a window: Foundry opens every a[href] in a new tab", () => {
  for ( const file of files("templates", ".hbs") ) assert.doesNotMatch(read(file), /href="#/, file);
});

test("every section link of the actor sheet has its section", async () => {
  const {CHARACTER_SHEET_SECTIONS} = await import("../module/helpers/character-sheet-view-models.mjs");
  const template = read("templates/actor/actor-sheet.hbs");
  for ( const {id} of CHARACTER_SHEET_SECTIONS ) assert.ok(template.includes(`data-section="${id}"`), id);
});

test("a window that is no sheet or dialog is a form, or Foundry takes its Tab key", () => {
  const windows = files("module/applications", ".mjs").map(file => [file, read(file)])
    .filter(([, source]) => /extends HandlebarsApplicationMixin\(ApplicationV2\)/.test(source) && !/frame: false/.test(source));
  assert.ok(windows.length >= 3);
  for ( const [file, source] of windows ) assert.match(source, /tag: "form"/, file);
});
