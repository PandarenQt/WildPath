import {test} from "node:test";
import assert from "node:assert/strict";
import {readdirSync, readFileSync} from "node:fs";
import {NOT_IN_SRD, srdWording} from "../scripts/content/srd-wording.mjs";

test("a converted text gets the SRD's own wording, at any depth, and ids stay as they are", () => {
  const given = {_id: "phbsplSomeonesId", system: {description: "<p>If it would undo the multiverse itself, threaten a city, or worse, you see an image; and your wish fails.</p>",
    list: ["Ask the DM (see chapter 7).", "<p>See the <em>Monster Manual</em>.</p><section class=\"fvtt advice\" style=\"x\"><p>Drag it.</p></section>"]}};
  assert.deepEqual(srdWording(given), {_id: "phbsplSomeonesId", system: {description: "<p>If it would undo the multiverse itself, your wish fails.</p>",
    list: ["Ask the GM (see \"Spells\").", "<p>See \"Monsters\".</p>"]}});
  assert.equal(srdWording("<h3 data-anchor=\"x\">Own</h3><p>Lore.</p><table><caption>Own Legacy Traits</caption>"), "<h3 data-anchor=\"x\">Own</h3><table><caption>Own Legacy Traits</caption>");
});

test("the SRD packs hold no book's words that the SRD leaves out", () => {
  for ( const pack of ["srd-items", "srd-creatures", "srd-classes", "srd-tables"] ) for ( const file of readdirSync(`packs/_source/${pack}`) ) {
    const text = readFileSync(`packs/_source/${pack}/${file}`, "utf8"), document = JSON.parse(text);
    assert.ok(!NOT_IN_SRD.has(document._id), file);
    assert.deepEqual(srdWording(document), document, file);
  }
});
