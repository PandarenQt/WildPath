import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {execFileSync} from "node:child_process";
import {gmNotice} from "../module/helpers/gm-notice.mjs";

test("a notice keeps a name with a <: Foundry shows its text as HTML", t => {
  const before = globalThis.foundry;
  t.after(() => { globalThis.foundry = before; });
  globalThis.foundry = {utils: {escapeHTML: text => text.replaceAll("<", "&lt;").replaceAll(">", "&gt;")}};
  const [shown, logged] = [[], []];
  gmNotice("KEY", {name: "Bob <the Bold>"}, undefined, {ui: {notifications: {warn: text => shown.push(text)}},
    logger: {warn: text => logged.push(text)}, game: {user: {isGM: true}, i18n: {format: (_key, {name}) => `${name} stays`}}});
  assert.deepEqual([shown, logged], [["Bob &lt;the Bold&gt; stays"], ["Wild Path | Bob <the Bold> stays"]]);
});

test("every notice that names something goes through noticeText", () => {
  // Formatted with a number only, or with names escaped already (the end-of-turn offer).
  const plain = /REFRESH\.(Done|AddDone|RemoveDone)|AttuneLimit|TurnEndOfferUsed/u;
  const files = execFileSync("git", ["ls-files", "module"], {encoding: "utf8"}).split("\n").filter(file => /\.m[jt]s$/u.test(file));
  const missed = files.flatMap(file => readFileSync(file, "utf8").split("\n").map((line, index) => [`${file}:${index + 1}`, line]))
    .filter(([, line]) => /notifications\??\.(warn|info|error|success)(\?\.)?\((?!noticeText\()[^"]*(format|Message\()/u.test(line) && !plain.test(line));
  assert.deepEqual(missed.map(([where]) => where), []);
});
