import assert from "node:assert/strict";
import {readFileSync, readdirSync} from "node:fs";
import test from "node:test";

const read = path => readFileSync(new URL(`../${path}`, import.meta.url), "utf8").replaceAll("\r\n", "\n");
const css = read("styles/wildpath.css").replace(/\/\*[\s\S]*?\*\//gu, "");
/** Every rule as [selector, body]; a rule inside an at-rule counts too. */
const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/gu)].map(([, selector, body]) => [selector.trim(), body]);
const bodyOf = part => rules.filter(([selector]) => selector.includes(part)).map(([, body]) => body).join("\n");

test("every dialog has the Wild Path look", () => {
  let calls = 0;
  for ( const file of readdirSync(new URL("../module", import.meta.url), {recursive: true}).filter(name => name.endsWith(".mjs")) ) {
    for ( const [call] of read(`module/${file}`).matchAll(/(?:DialogV2\??\.(?:confirm|input|prompt|wait)(?:\?\.)?\(\{|\.deleteDialog\().{0,80}/gsu) ) {
      calls++;
      assert.match(call, /\(\{\s*classes: \["wildpath", "themed", "theme-light"/u, file);
    }
  }
  assert.ok(calls >= 20, `${calls} calls found`);
});

test("the dark HUD keeps its light button text under Foundry's light theme", () => {
  for ( const file of ["action-bar", "combat-carousel", "party-frame", "landing-page"] )
    assert.match(read(`module/applications/${file}.mjs`), /classes: \["wildpath", "[a-z-]+", "themed", "theme-dark"\]/u, file);
});

test("a list to pick several from shows its lines: Foundry gives every select the height of one", () => {
  assert.match(bodyOf(".wildpath.dialog select[multiple]"), /height: auto/u);
});

test("windows are flat: Foundry's shadows are reset and none is added", () => {
  assert.match(bodyOf(".window-content *"), /box-shadow: none;\s*text-shadow: none;/u);
  assert.doesNotMatch(css, /(?:box|text)-shadow: (?!none)/u);
});

test("a window's scrollbar is ink wherever it scrolls: Foundry's universal rule reads its own property", () => {
  assert.match(bodyOf(".application.wildpath .window-content"), /--color-scrollbar: var\(--wp-border-strong\)/u);
});

test("every sheet's window can be made narrower or wider: Foundry's own sheets can't", () => {
  for ( const sheet of ["actor", "vehicle", "item", "effect"] ) {
    assert.match(read(`module/applications/${sheet}-sheet.mjs`), /window: \{ ?resizable: true ?\}/u, sheet);
  }
});

test("a description being read shows whole, not in a box with its own scrollbar", () => {
  assert.match(bodyOf(".application.wildpath prose-mirror.inactive"), /height: auto;[^}]*\n[^}]*position: static/u);
});

test("the actor sheet's tabs stick to the top, its sections are panels, and its headings are lines", () => {
  const own = selector => rules.find(([entry]) => entry === `.wildpath.actor-sheet ${selector}`)?.[1] ?? "";
  assert.match(own(".sheet-nav"), /position: sticky;[^}]*grid-template-columns: repeat\(5/u);
  // What scrolls under it must not show at its round corners, so the rounded bar lies on a square of the page's colour.
  assert.match(own(".sheet-nav"), /background: var\(--wp-bg\)/u);
  assert.doesNotMatch(own(".sheet-nav"), /border-radius/u);
  assert.match(own(".sheet-nav::before"), /z-index: -1;[^}]*border-radius: 8px/u);
  assert.match(own(".sheet-nav .section-link"), /background: transparent/u);
  assert.match(own(".sheet-section"), /border: 1px solid var\(--wp-border\)/u);
  assert.match(own(":is(.section-heading, .list-heading)"), /display: flex/u);
});

test("on a tablet the AC and Spell DC pills stay pills: their numbers reach 24px, not a button's 44px", () => {
  const tall = rules.filter(([selector, body]) => selector.includes(".actor-sheet :is(button") && /min-height: 44px/u.test(body));
  assert.equal(tall.length, 1);
  assert.match(tall[0][0], /:not\(\.explained\)/u);
  assert.match(bodyOf("button.explained"), /min-width: 24px; min-height: 24px/u);
});

test("a class's list of levels folds, and stays as its reader left it, so the tabs under it are in reach", () => {
  const header = read("templates/item/header.hbs");
  assert.match(header, /<details class="progression-levels" data-sync="levels"\{\{#if \(lte progression\.levels\.length 3\)\}\} open\{\{\/if\}\}>\s*<summary>/u);
  assert.match(header, /\{\{#each progression\.levels as \|row\|\}\}[\s\S]*<\/ol>\s*<\/details>/u);
});

test("a row that can't be used fades its picture only, and its reason shows whole", () => {
  const faded = rules.filter(([selector, body]) => selector.includes(".unavailable") && /opacity/u.test(body)).map(([selector]) => selector);
  assert.deepEqual(faded, [".wildpath.actor-sheet .sheet-row.unavailable .row-image"]);
  assert.doesNotMatch(bodyOf(".row-detail"), /capitalize|nowrap|ellipsis/u);
});

test("the action bar has a height limit, and its groups scroll before the rest", () => {
  const own = selector => rules.find(([entry]) => entry === selector)?.[1] ?? "";
  assert.match(own("#wildpath-action-bar .wildpath-action-bar"), /max-height: calc\(45vh \/ var\(--ui-scale, 1\)\); overflow-y: auto/u);
  // The party frame makes room for that height only where the bar can reach under it, so a laptop's screen shows the whole party.
  assert.match(own("#wildpath-party-frame"), /--reach: [^;]*--wp-party-right[^;]*;\s*margin: [^;]*clamp\(150px, var\(--reach\) \* 999, [^;]*45vh/u);
  // A failed death save stays beside its cross.
  assert.match(own("#wildpath-party-frame .death-saves"), /flex-wrap: nowrap/u);
  assert.match(own("#wildpath-action-bar .bar-groups"), /min-height: 2\.25rem; overflow-y: auto/u);
  assert.match(bodyOf("> :not(.bar-groups)"), /flex: none/u);
});

test("a check's and a save's total show on the sheet itself, not only in the tooltip", () => {
  const sheet = read("templates/actor/actor-sheet.hbs");
  for ( const kind of ["check", "save"] ) assert.match(sheet, new RegExp(`<i class="[^"]+" inert></i> \\{\\{ability\\.${kind}\\.total\\}\\}</button>`, "u"));
});

test("a Bastion's facility has a Delete button of its own: no other list on the sheet shows it", () => {
  const list = read("templates/actor/actor-sheet.hbs").match(/\{\{#each bastion as \|facility\|\}\}[\s\S]*?<\/li>/u)[0];
  assert.match(list, /data-action="deleteItem"[^>]*\{\{facility\.name\}\}/u);
});

test("a rule row's lists are as wide as the name chosen, so a long one is never cut", () => {
  assert.match(bodyOf(".rule-row > select"), /flex-basis: auto; max-width: 100%; field-sizing: content/u);
});
