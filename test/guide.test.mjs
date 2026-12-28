import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {markdownToHtml} from "../scripts/content/build-guide.mjs";
import {WILDPATH} from "../module/config.mjs";
import {AUTOMATION_EVENT_TYPES} from "../module/helpers/automation-events.mjs";
import {gmDamageDefinition} from "../module/applications/gm-damage.mjs";

test("the guide's Markdown becomes its pages' HTML: headings, lists, tables, code and inline marks", () => {
  assert.equal(markdownToHtml("## A\n\nSome **b** and `c`\nwrapped.\n\n- one\n  more\n- two\n\n| X | Y |\n| --- | --- |\n| 1 | 2 |\n\n```\nnode a <b>\n```"),
    ["<h2>A</h2>", "<p>Some <strong>b</strong> and <code>c</code> wrapped.</p>", "<ul>", "<li>one more</li>", "<li>two</li>", "</ul>",
      "<table><thead><tr><th>X</th><th>Y</th></tr></thead><tbody><tr><td>1</td><td>2</td></tr></tbody></table>",
      "<pre><code>node a &lt;b&gt;</code></pre>"].join("\n"));
});

test("the guide compendium is built from docs/guide, a page per file", () => {
  const guide = JSON.parse(readFileSync("packs/_source/guide/wildpath-guide.json", "utf8"));
  assert.equal(guide.pages.length, 9);
  assert.ok(guide.pages.every(page => page.text.content && !page.text.content.includes("```")));
});

const page = name => readFileSync(`docs/guide/${name}.md`, "utf8");
const lang = JSON.parse(readFileSync("lang/en.json", "utf8")).WILDPATH;

test("the settings page names every setting and button of the settings window", () => {
  const settings = page("08-settings");
  // The sources share one row, and a name's bracket ("(Baldur's Gate 3)") is the row's text.
  const named = Object.entries(lang.SETTINGS).filter(([key]) => key !== "Source").map(([, {Name}]) => Name).filter(Boolean);
  assert.ok(named.length > 15);
  for ( const name of [...named, lang.SOUNDS.Title, lang.LANGUAGES.Fonts, lang.REFRESH.Title, lang.PACKS.Guide] ) {
    assert.ok(settings.includes(`| ${name.replace(/ \([^)]*\)$/u, "")}`), name);
  }
  assert.ok(settings.includes(JSON.parse(readFileSync("system.json", "utf8")).bugs));
});

test("each ability's own name and the SRD's are in the guide's table and its tooltip", () => {
  const table = page("03-characters");
  for ( const [name, standard] of Object.entries({Might: "Strength", Agility: "Dexterity", Fortitude: "Constitution", Intellect: "Intelligence", Wits: "Wisdom", Presence: "Charisma"}) ) {
    assert.ok(table.includes(`| ${lang.ABILITIES[name]} | ${standard} |`), name);
    assert.ok(lang.ABILITY_HINTS[name].includes(standard), name);
    assert.equal(WILDPATH.ABILITIES[name.toLowerCase()].hint, `WILDPATH.ABILITY_HINTS.${name}`);
  }
  // One set of names everywhere else.
  for ( const file of ["02-playing", "05-gm-tools", "06-exploration", "07-conditions"] ) {
    assert.doesNotMatch(page(file), /\b(?:Strength|Dexterity|Constitution|Wisdom|Charisma)\b/u, file);
  }
});

test("what the macros page says a script may call is there", () => {
  const macros = page("09-macros");
  const read = path => readFileSync(path, "utf8");
  for ( const [call, source, pattern] of [["game.wildpath.useItem(", "wildpath.mjs", /game\.wildpath = \{.*useItem/u],
    ["game.wildpath.dealDamage(", "module/resolvers/foundry-multiplayer-runtime.mjs", /^ +dealDamage: /mu],
    ["item.use()", "module/documents/item.mjs", /^ +async use\(/mu], ["actor.rollTest(", "module/documents/actor.mjs", /^ +async rollTest\(/mu],
    ["wildpath.automationEvent", "module/resolvers/foundry-multiplayer-runtime.mjs", /callAll\("wildpath\.automationEvent"/u]] ) {
    assert.ok(macros.includes(call), call);
    assert.match(read(source), pattern, call);
  }
  assert.deepEqual([...new Set([...macros.matchAll(/`(movement\.\w+)`/gu)].map(([, type]) => type))].filter(type => !Object.values(AUTOMATION_EVENT_TYPES).includes(type)), []);
  const damage = new Function(`return ${/damage: (\{.*\}),/u.exec(macros)[1]}`)();
  assert.ok(gmDamageDefinition(damage, "Damage")?.save);
});
