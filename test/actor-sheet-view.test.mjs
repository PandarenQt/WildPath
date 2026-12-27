import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";

const read = path => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const sheets = ["templates/actor/actor-sheet.hbs", "templates/actor/vehicle-sheet.hbs"];

test("the commands of an Action, gear or effect row are one group, so they never each take a row of their own", () => {
  const rows = sheets.flatMap(file => read(file).match(/<li class="sheet-row (?:action|gear|effect)-row[\s\S]*?<\/li>/gu));
  assert.equal(rows.length, 4);
  for ( const row of rows ) {
    const [before, commands] = row.split('<div class="row-commands">');
    assert.ok(commands, row);
    assert.doesNotMatch(before, /data-action="(?:useItem|togglePrepared|toggleEquipped|toggleEffect|deleteItem|deleteEffect)"/u);
    assert.match(commands, /data-action="delete(?:Item|Effect)"[\s\S]*<\/button>\s*<\/div>\s*<\/li>$/u);
  }
});
