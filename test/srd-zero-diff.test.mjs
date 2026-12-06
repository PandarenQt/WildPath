import {test} from "node:test";
import assert from "node:assert/strict";
import {zeroDiffFailures} from "../scripts/content/check-srd-zero-diff.mjs";

const manifest = (stamp, version = "1.0.0") => JSON.stringify({version, flags: {wildpath: {contentStamp: stamp}}}, null, 2);

test("the SRD zero-diff check ignores line endings and fails on a content change", () => {
  assert.deepEqual(zeroDiffFailures([
    {path: "packs/_source/srd-items/a.json", head: "{\r\n  \"a\": 1\r\n}\r\n", current: "{\n  \"a\": 1\n}\n"},
    {path: "docs/content/srd-conversion.md", head: "# Report\n| A |\n", current: "# Report\n| B |\n"}
  ]), ["docs/content/srd-conversion.md"]);
});

test("the SRD zero-diff check fails on an added or a deleted file", () => {
  assert.deepEqual(zeroDiffFailures([
    {path: "packs/_source/srd-items/new.json", head: null, current: "{}\n"},
    {path: "packs/_source/srd-items/gone.json", head: "{}\n", current: null}
  ]), ["packs/_source/srd-items/new.json", "packs/_source/srd-items/gone.json"]);
});

test("the SRD zero-diff check compares system.json by its content stamp only", () => {
  assert.deepEqual(zeroDiffFailures([{path: "system.json", head: manifest("abc"), current: manifest("abc", "2.0.0").replace(/\n/g, "\r\n")}]), []);
  assert.deepEqual(zeroDiffFailures([{path: "system.json", head: manifest("abc"), current: manifest("def")}]), ["system.json"]);
});
