import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {test} from "node:test";

import {rollRecord} from "../module/adapters/foundry-v14-roll-breakdown.mjs";
import {hideGmParts, onRollCardRender} from "../module/adapters/foundry-v14-chat-card-interactions.mjs";
import {statisticParts} from "../module/helpers/breakdowns.mjs";
import {projectResolutionResultForCard, projectRollRequestForChooser, sanitizeResolutionResultForTransport} from "../module/helpers/multiplayer-authority.mjs";
import {damageDetails, requestBreakdown, rollDetails, rollDetailsHtml} from "../module/helpers/roll-details.mjs";
import {createD20RollRequest, createRollResult} from "../module/helpers/rolls.mjs";

const lang = JSON.parse(readFileSync(new URL("../lang/en.json", import.meta.url), "utf8"));
const localize = key => key.split(".").reduce((node, part) => node?.[part], lang) ?? key;
const format = (key, data) => localize(key).replace(/\{(\w+)\}/gu, (_, name) => data[name]);
const escape = text => String(text).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
const words = {localize, format, escape};
const text = html => html.replaceAll("</div>", "\n").replaceAll("</li>", "\n").replaceAll(/<\/(dt|summary)>/gu, " ").replaceAll(/<[^>]+>/gu, "").trim().split("\n");

const RECORD = {parts: [{name: "Might", value: "+3"}, {name: "Bless", value: "+1d4"}], reasons: [{mode: "advantage", name: "Prone"}], open: true};
/** An attack of 1d20 + 5 + 1d4 with Advantage: 14 kept, 6 dropped, a 3 on the d4. */
function attack({breakdown = RECORD, rollMode = "advantage", natural = 14, id = "attack", metadata = {}} = {}) {
  const request = createD20RollRequest({id, resolutionId: "r", type: "attack", modifier: 5, rollMode, authority: {kind: "source-controller"}, visibility: "public",
    definition: {dice: [{id: "d20", number: 1, faces: 20, purpose: "d20"}, {id: "bonus:0", number: 1, faces: 4, purpose: "bonus"}]},
    expected: {validateTotalFromNatural: true, modifierTotal: null}, metadata: {rollKind: "attack", breakdown, ...metadata}});
  const result = createRollResult({request, natural, total: natural + 8, dice: [
    {number: (rollMode === "normal") ? 1 : 2, faces: 20, results: [{result: natural, active: true}, ...((rollMode === "normal") ? [] : [{result: 6, discarded: true}])]},
    {number: 1, faces: 4, results: [{result: 3, active: true}]}]});
  return {request, result};
}

test("a roll's rows add up to its total: its die, each part with what a bonus die rolled, what no part names, and why it had Advantage", () => {
  const {request, result} = attack();
  const html = rollDetailsHtml(rollDetails(request, result), words);
  assert.deepEqual(text(html), ["Advantage Breakdown d20 14 (dropped 6)", "Might +3", "Bless +1d4 (3)", "Other rules +2", "To hit 22", "Advantage: Prone"]);
  assert.match(html, /^<details class="wildpath-roll-details"><summary>/u, "closed at first, opened by the browser's own keyboard control");
  assert.match(rollDetailsHtml(rollDetails(...Object.values(attack({breakdown: {...RECORD, parts: [{name: "<b>Axe</b>", value: "+3"}]}}))), words), /&lt;b&gt;Axe/u);
});

test("the reasons told are those of the mode it was rolled with; what cancelled it says so", () => {
  const reasons = breakdown => (rollMode => requestBreakdown(attack({breakdown: {...RECORD, ...breakdown}, rollMode}).request).reasons.map(({mode, name}) => `${mode} ${name}`));
  assert.deepEqual(reasons({})("normal"), [], "an effect an earlier ray used up");
  assert.deepEqual(reasons({})("disadvantage"), ["disadvantage WILDPATH.REASONS.Other"], "a reroll's own mode");
  const both = {reasons: [{mode: "advantage", name: "Prone"}, {mode: "disadvantage", name: "Poisoned"}]};
  assert.deepEqual(reasons(both)("normal"), ["advantage Prone", "disadvantage Poisoned"], "each cancelling the other");
  assert.deepEqual(reasons({changed: [{mode: "normal", name: "Clockwork"}]})("normal"), ["advantage Prone", "normal Clockwork"]);
});

test("a card tells where a player's creature's roll came from, and a foe's only on a card GMs alone read", () => {
  const card = (breakdown, messageMode) => {
    const {request, result} = attack({breakdown});
    const sanitized = sanitizeResolutionResultForTransport({state: {id: "r", status: "completed", rollResults: [{requestId: "attack", type: "attack-roll",
      rollRequest: request, rollResult: result}]}});
    return projectResolutionResultForCard(sanitized, {messageMode, initiatorUserId: "gm-a", gmUserIds: ["gm-a"]});
  };
  const foe = {parts: [{name: "Secret Blade", value: "+3"}], reasons: [{mode: "advantage", name: "Secret Aura"}]};
  assert.equal(card(RECORD, "public").rolls[0].details.parts[0].name, "Might");
  assert.deepEqual(card(foe, "public").rolls[0].details, {mode: "advantage"}, "only what its dice show anyway");
  assert.doesNotMatch(JSON.stringify(card(foe, "public")), /Secret/u);
  assert.equal(card(foe, "gm").rolls[0].details.parts[0].name, "Secret Blade");
  assert.doesNotMatch(JSON.stringify(projectRollRequestForChooser(attack({breakdown: foe}).request).source ?? null), /Secret/u);
});

test("a natural 1 and 20 are said in words, for typed dice too; a 1 its floor raises is not one", () => {
  const html = (natural, extra = {}) => { const {request, result} = attack({natural, rollMode: "normal", breakdown: null}); return rollDetailsHtml(rollDetails({...request, ...extra}, {...result, dice: []}), words); };
  assert.deepEqual([1, 20, 14].map(natural => text(html(natural))[0]), ["Natural 1", "Natural 20", ""]);
  assert.equal(html(1, {expected: {naturalMinimum: 10}}), "");
});

test("a reroll takes the old roll's place on the card, the old total struck beside the new with what caused it; a hidden old one leaves no trace", () => {
  const row = (id, natural, extra = {}, metadata = {}) => { const {request, result} = attack({id, natural, rollMode: "normal", metadata});
    return {requestId: id, type: "attack-roll", rollRequest: request, rollResult: result, targetKey: "t", ...extra}; };
  const card = (rows, messageMode = "public") => projectResolutionResultForCard(sanitizeResolutionResultForTransport({state: {id: "r", status: "completed", rollResults: rows}}),
    {messageMode, initiatorUserId: "gm-a", gmUserIds: ["gm-a"]}).rolls;
  const again = row("again", 14, {rerolledBy: "WILDPATH.INSPIRATION.Title"});
  const [only, ...rest] = card([row("first", 1), again]);
  assert.equal(rest.length, 0, "one roll on the card, not two");
  assert.deepEqual(only.details.was, {total: 9, by: "WILDPATH.INSPIRATION.Title"});
  assert.match(rollDetailsHtml(only.details, words), /Was <s>9<\/s>, now 22 \(Heroic Inspiration\)/u);
  // A die added in between, then the d20 set to 20 (Portent): the total it had come to, and its label names what did it.
  const set = {requestId: null, type: "attack-set-natural", targetKey: "t", addedBy: "Portent", roll: {total: 32, natural: 20}};
  const added = {requestId: "die", type: "attack-added-die", targetKey: "t", addedBy: "Bardic", rollRequest: {id: "die", type: "damage", visibility: "public"}, rollResult: {total: 4}, roll: {total: 13}};
  const rolls = card([row("first", 1), added, set]);
  assert.deepEqual(rolls.map(roll => [roll.requestId, roll.details?.was?.total, roll.details?.natural]), [["die", undefined, undefined], [null, 13, 20]]);
  assert.deepEqual([rolls[1].details.d20, rolls[1].details.total], [{natural: 20}, 32]);
  const hidden = row("first", 1);
  hidden.rollRequest = {...hidden.rollRequest, visibility: "gm-only"};
  assert.equal(card([hidden, again])[0].details.was, undefined);
  assert.equal(card([hidden, again], "gm")[0].details.was.total, 9);
});

test("a record names only what the roller's player may know: no unidentified Item, unseen bearer, foe's own feature or unseen foe", () => {
  const entry = (id, parent) => ({id, mode: "advantage", value: 1, source: {parent}});
  const foe = {uuid: "Actor.foe", hasPlayerOwner: false, effects: [{id: "prone", statuses: new Set(["prone"])}, {id: "secret", statuses: new Set()}]};
  const hidden = {id: "hidden", hidden: true, actor: {uuid: "Actor.hidden"}};
  const token = {id: "hero", actor: {uuid: "Actor.hero"}, parent: {tokens: [hidden]}};
  const names = (sources, options = {}) => rollRecord({roller: {uuid: "Actor.hero", hasPlayerOwner: true}, token, others: [foe], sources, parts: () => [], ...options}).reasons.map(({name}) => name);
  assert.deepEqual(names([entry("a", {type: "item", uuid: "Actor.hero.Item.r", name: "Ring of Doom", unidentified: true, shownName: "Plain Ring"})]), ["Plain Ring"]);
  assert.deepEqual(names([entry("a", {type: "item", name: "Dread Aura", bearerTokenId: "hidden"})]), ["WILDPATH.REASONS.Unseen"]);
  assert.deepEqual(names([entry("a", {type: "item", uuid: "Actor.foe.Item.x", name: "Cursed Hide"}), entry("b", {type: "effect", id: "secret", uuid: "Actor.foe.ActiveEffect.secret", name: "Plot"}),
    entry("c", {type: "effect", id: "prone", uuid: "Actor.foe.ActiveEffect.prone", name: "Prone"})]), ["WILDPATH.REASONS.OtherCreature", "Prone"], "what its Token shows is named");
  assert.deepEqual(names([entry("close-combat", null)]), ["WILDPATH.REASONS.CloseCombat"]);
  assert.deepEqual(names([entry("close-combat", null)], {unseenFoe: true}), ["WILDPATH.REASONS.Unseen"]);
  assert.equal(rollRecord({roller: foe, parts: () => []}).open, undefined, "a foe's own record is not the table's");
  const parts = rollRecord({roller: {uuid: "Actor.hero"}, parts: nameOf => statisticParts({totalModifier: 4, abilityModifier: 1, trace: {applied: [
    entry("r", {unidentified: true, shownName: "Plain Ring", name: "Ring of Doom"})]}}, "agility", nameOf, 2)}).parts;
  assert.deepEqual(parts.slice(1), [{name: "Plain Ring", value: "+1"}, {name: "WILDPATH.COVER.half", value: "+2"}]);
});

test("a sheet roll's card has its details below its total, not for a reader the roll is hidden from; an old card is left alone", () => {
  const {request, result} = attack();
  globalThis.game = {i18n: {localize, format}};
  globalThis.foundry = {utils: {escapeHTML: escape}};
  const drawn = message => { let added = ""; onRollCardRender(message, {querySelector: () => ({insertAdjacentHTML: (_at, html) => { added += html; }})}); return added; };
  const flags = {wildpath: {rollDetails: rollDetails(request, result)}};
  assert.match(drawn({isContentVisible: true, flags}), /wildpath-roll-details/u);
  assert.equal(drawn({isContentVisible: false, flags}), "");
  assert.equal(drawn({isContentVisible: true, flags: {wildpath: {rollTest: {}}}}), "");
});

test("the roll prompt tells what the roll adds and the least and most it can come to, never a DC", async () => {
  globalThis.game = {i18n: {localize, format}};
  const {createFoundryV14PromptAdapter} = await import("../module/adapters/foundry-v14-prompt-adapter.mjs");
  const {request} = attack();
  let content = "";
  const adapter = createFoundryV14PromptAdapter({DialogV2: {input: async options => { content = options.content; return {natural: 14, total: 22}; }}});
  await adapter.request({id: request.id, resolutionId: "r", type: "roll", payload: {rollRequest: projectRollRequestForChooser({...request, dc: {value: 17}})}}, {isGM: false});
  assert.match(content, /aria-describedby="wildpath-roll-about"/u);
  for ( const line of ["Might +3, Bless +1d4, Other rules +2", "Advantage: Prone", "Lowest total 7, highest 29"] ) assert.ok(content.includes(line), line);
  assert.doesNotMatch(content, /17/u);
});

test("damage dice are told as they counted: at least a minimum, one left out, one rolled again; a save's half; what was rolled stays readable", () => {
  const die = (results, modifiers = []) => ({number: results.length, faces: 6, modifiers, results});
  const active = result => ({result, active: true});
  const request = {type: "damage", definition: {modifierTotal: 3}, metadata: {rollKind: "damage", breakdown: {parts: [{name: "Might", value: "+3"}], reasons: [], open: true}}};
  const lines = (dice, total, dealt) => text(rollDetailsHtml(damageDetails(request, {total, dice}, dealt), words, total));
  assert.deepEqual(lines([die([active(1), active(5)], ["min3"])], 11), ["Breakdown Dice 1 counts as 3, 5", "Might +3", "Total 11"]);
  assert.deepEqual(lines([die([{result: 2, active: false}, active(6)])], 9)[0], "Breakdown Dice (dropped 2), 6");
  const again = {metadata: {rollRequestId: "d", empowered: 1, rerolledFaces: [4, 5]}};
  assert.deepEqual(lines([die([active(1), active(5)])], 9, [again]), ["Was 9, now 12 Breakdown Dice 1 counts as 4, 5", "Might +3", "Total 12"]);
  const saved = {metadata: {saveOutcomeDamagePolicy: {success: true, multiplier: 0.5, adjustedAmount: 4}}};
  assert.equal(lines([die([active(1), active(5)])], 9, [{metadata: {}}, saved])[0], "Halved on a save: 4 Breakdown Dice 1, 5");
  assert.equal(damageDetails({type: "damage"}, {total: 4, dice: []}, [{metadata: {saveOutcomeDamagePolicy: {success: false, multiplier: 0.5, adjustedAmount: 2}}}]), null,
    "a failure halved by its creature's own Evasion is not told");
  assert.deepEqual(damageDetails({type: "damage"}, {total: 12, dice: []}, [{metadata: {rerolledFaces: null}}]), {highest: true});
  assert.equal(damageDetails({type: "damage"}, {total: 4, dice: [die([active(4)])]}), null, "plain dice with nothing added need no line");
});

test("damage rolled again shows its new total in one row; a foe's tells its dice, never where its modifier came from", () => {
  const roll = {evaluated: true, total: 9};
  const request = {id: "d", type: "damage", visibility: "public", definition: {modifierTotal: 3, dice: [{number: 2, faces: 6}]},
    metadata: {rollKind: "damage", breakdown: {parts: [{name: "Secret Blade", value: "+3"}], reasons: []}}};
  const rolls = projectResolutionResultForCard(sanitizeResolutionResultForTransport({state: {id: "r", status: "completed",
    rollResults: [{requestId: "d", type: "damage-roll", rollRequest: request, rollResult: {total: 9, dice: [{faces: 6, results: [{result: 1}, {result: 5}]}], raw: {foundryRoll: roll}}},
      {requestId: "e", type: "damage-roll", rollRequest: {id: "e", type: "custom", visibility: "public", metadata: {rollKind: "damage-empowered"}}, rollResult: {total: 4}}],
    results: {damageResolution: {results: [{components: [{metadata: {rollRequestId: "d", empowered: 1, rerolledFaces: [4, 5]}}]}]}}}}),
  {messageMode: "public", initiatorUserId: "gm-a", gmUserIds: ["gm-a"]}).rolls;
  assert.deepEqual(rolls.map(({requestId, total, foundryRoll, details}) => [requestId, total, foundryRoll, details]), [["d", 12, null,
    {was: {total: 9}, dice: [{rolled: 1, counts: 4}, {rolled: 5}], again: true, total: 12}]]);
  assert.doesNotMatch(JSON.stringify(rolls), /Secret/u);
});

test("of several rays only the first is ever rolled again: it is the one the reroll replaces, the others keep their rows", () => {
  const ray = (id, natural, instance) => { const {request, result} = attack({id, natural, rollMode: "normal"});
    return {requestId: id, type: "attack-roll", rollRequest: request, rollResult: result, ...(instance === undefined ? {targetKey: "attack", rerolledBy: "Secret Blade", rerolledTold: "WILDPATH.REASONS.OtherCreature"} : {instance})}; };
  const card = (rows, messageMode = "public") => projectResolutionResultForCard(sanitizeResolutionResultForTransport({state: {id: "r", status: "completed", rollResults: rows}}),
    {messageMode, initiatorUserId: "gm-a", gmUserIds: ["gm-a"]}).rolls;
  const rays = [ray("one", 2, 0), ray("two", 15, 1), ray("three", 17, 2)];
  const rolls = card([...rays, ray("again", 12)]);
  assert.deepEqual(rolls.map(({requestId, details}) => [requestId, details.was?.total]), [["two", undefined], ["three", undefined], ["again", 10]]);
  assert.equal(rolls[2].details.was.by, "WILDPATH.REASONS.OtherCreature");
  assert.doesNotMatch(JSON.stringify(rolls), /Secret/u);
  assert.equal(card([...rays, ray("again", 12)], "gm")[2].details.was.by, "Secret Blade");
  // A reroll of a reroll shows the one just before it, and no roll twice.
  assert.deepEqual(card([...rays, ray("again", 12), ray("more", 18)]).map(({requestId, details}) => [requestId, details.was?.total]),
    [["two", undefined], ["three", undefined], ["more", 20]]);
});

test("a GM's own card made public later tells players only what a monster's roll was, not where it came from", () => {
  const foe = rollDetailsHtml(rollDetails(...Object.values(attack({breakdown: {...RECORD, open: undefined}}))), words);
  assert.match(foe, /^<details class="wildpath-roll-details" data-gm-only>/u);
  assert.doesNotMatch(rollDetailsHtml(rollDetails(...Object.values(attack())), words), /data-gm-only/u);
  const drawn = (isGM, marks) => {
    let left = "all of it";
    globalThis.game = {i18n: {localize, format}, user: {isGM}};
    globalThis.document = {createElement: () => ({children: [], append(...nodes) { this.children.push(...nodes); }, get childElementCount() { return this.children.length; }})};
    hideGmParts({querySelectorAll: selector => { assert.equal(selector, ".wildpath-roll-details[data-gm-only]");
      return [{querySelectorAll: () => marks, replaceWith: (...nodes) => { left = nodes.map(node => node.children).flat(); }}]; }});
    return left;
  };
  assert.deepEqual([drawn(true, ["Advantage"]), drawn(false, ["Advantage"]), drawn(false, [])], ["all of it", ["Advantage"], []]);
});

test("worst-case details: nothing in them becomes HTML, whatever a message's flags hold; zero, negative and huge numbers are shown", () => {
  const bad = "<img src=x onerror=alert(1)>";
  const html = rollDetailsHtml({mode: "advantage", natural: bad, was: {total: bad, by: bad}, half: bad, floor: bad, total: bad, d20: {natural: bad, counted: bad, dropped: bad},
    dice: [{rolled: bad}, {rolled: bad, counts: bad}, {rolled: bad, out: true}], parts: [{name: bad, value: bad, rolled: bad}], reasons: [{mode: bad, name: bad}]}, words);
  assert.doesNotMatch(html, /<img/u);
  assert.deepEqual(text(rollDetailsHtml({parts: [{name: "Bane", value: "-1d4", rolled: 4}], d20: {natural: 1}, total: 0, was: {total: -3}, open: true}, words)).slice(0, 3),
    ["Was -3, now 0 Breakdown d20 1", "Bane -1d4 (4)", "Total 0"]);
  assert.match(rollDetailsHtml({parts: [], total: 1e9, half: 0, open: true}, words), /Halved on a save: 0.*1000000000/u);
});

test("an attack or a check lowered after its roll shows what it counted at; only the ray that was lowered does", () => {
  const row = (id, extra = {}, metadata = {}) => { const {request, result} = attack({id, rollMode: "normal", metadata});
    return {requestId: id, type: "attack-roll", rollRequest: request, rollResult: result, ...extra}; };
  const card = (rollResults, input) => projectResolutionResultForCard(sanitizeResolutionResultForTransport({state: {id: "r", status: "completed", rollResults, input}}),
    {messageMode: "public", initiatorUserId: "gm-a", gmUserIds: ["gm-a"]}).rolls;
  const lowered = (kind, total) => ({total, modifiers: [{id: `${kind}-penalty`, value: total - 22}]});
  const [only] = card([row("first")], {attack: {roll: lowered("attack", 17)}});
  assert.deepEqual(text(rollDetailsHtml(only.details, words)), ["Lowered to 17 Breakdown d20 14", "Might +3", "Bless +1d4 (3)", "Other rules +2", "Taken off by a reaction -5", "To hit 17"]);
  const rays = card([row("first", {instance: 0}), row("second", {instance: 1})], {attack: {rolls: [{total: 22}, lowered("attack", 15)], roll: {total: 22}}});
  assert.deepEqual(rays.map(ray => ray.details.lowered), [undefined, 15]);
  assert.equal(card([row("check", {}, {rollKind: "check"})], {check: {roll: lowered("check", 12)}})[0].details.lowered, 12);
  const [foe] = card([{...row("foe"), rollRequest: attack({id: "foe", rollMode: "normal", breakdown: {parts: [], reasons: []}}).request}], {attack: {roll: lowered("attack", 17)}});
  assert.deepEqual(foe.details, {lowered: 17}, "a foe's says no more than that");
});
