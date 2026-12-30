import assert from "node:assert/strict";
import {readFileSync, readdirSync} from "node:fs";
import test from "node:test";

const folder = new URL("../templates/", import.meta.url);
const templates = Object.fromEntries(readdirSync(folder, {recursive: true}).filter(name => name.endsWith(".hbs"))
  .map(name => [name.replaceAll("\\", "/"), readFileSync(new URL(name.replaceAll("\\", "/"), folder), "utf8").replace(/\{\{!--[^]*?--\}\}|<br>/gu, "")]));

test("every field has a name: its label's first, or its own", () => {
  let fields = 0;
  const unnamed = [];
  for ( const [file, text] of Object.entries(templates) ) {
    // The fields still to come that the open label names: a label names only its first.
    let names = 0;
    for ( const [tag, close, kind] of text.matchAll(/<(\/?)(label|input|select|textarea|prose-mirror|multi-select)\b[^>]*>/gu) ) {
      if ( kind === "label" ) names = close ? 0 : 1;
      else if ( !close && !tag.includes('type="hidden"') ) {
        fields++;
        // Foundry's own elements hold the control, so they need the name themselves (nameInnerControls).
        const named = /aria-label(?:ledby)?=/u.test(tag) || (names && !/-/u.test(kind));
        if ( !named ) unnamed.push(`${file}: ${tag}`);
        names = 0;
      }
    }
  }
  assert.deepEqual(unnamed, []);
  assert.ok(fields > 200, `${fields} fields found`);
});

test("a control repeated on every row says which one it acts on", () => {
  for ( const file of ["actor/actor-sheet.hbs", "actor/vehicle-sheet.hbs"] ) {
    const controls = [...templates[file].matchAll(/<(?:button|input|select)\b[^>]*?(?:row-command|class="base"|class="quantity"|saveProficient|icon-roll|data-aboard-index|data-item-order)[^>]*>/gu)].map(([tag]) => tag)
      .filter(tag => !/createItem|createEffect|toggleSpellChoice|defenses\.ac/u.test(tag));
    assert.ok(controls.length >= 6);
    for ( const tag of controls ) assert.match(tag, /aria-label="[^>]*(?:(?:\.name|\.label|\{\{label)\}\}|name=\w+\.name|VEHICLE\.HitPoints)/u, `${file}: ${tag}`);
  }
});

test("a refused edit's reasons are tied to its field", () => {
  for ( const file of ["item/advanced.hbs", "effect/rule-elements.hbs"] ) {
    const editors = templates[file].match(/<textarea[^>]*>/gu);
    for ( const editor of editors ) {
      const id = editor.match(/aria-invalid="true" aria-describedby="([^"]+)"/u)?.[1];
      assert.ok(id && templates[file].includes(`<ul class="${file.startsWith("item") ? "json-errors" : "builder-issues"}" id="${id}">`), editor);
    }
  }
});

test("Foundry's editors and multi-selects pass their name on to what the keyboard reaches", async () => {
  const {nameInnerControls} = await import("../module/applications/sheet-form.mjs");
  const named = {getAttribute: name => (name === "aria-label") ? "Biography" : null};
  const control = {parentElement: {closest: selector => ((selector === "[aria-label]") ? named : null)}, setAttribute(name, value) { this[name] = value; }};
  nameInnerControls({querySelectorAll: selector => (/prose-mirror.+button.+multi-select.+select.+document-tags.+input/u.test(selector) ? [control] : [])});
  assert.equal(control["aria-label"], "Biography");
});
