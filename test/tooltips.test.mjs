import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {srdItem} from "./fixtures/packed.mjs";
import {setGlobals} from "./fixtures/restore-globals.mjs";
import {linesOf, tips} from "./fixtures/tips.mjs";
import "./fixtures/foundry-actor-globals.mjs";
import {WILDPATH} from "../module/config.mjs";
import {actionTip, conditionTip, itemTip, plainText, rollTip} from "../module/helpers/tooltips.mjs";
import {effectSourceName} from "../module/helpers/effect-views.mjs";

/* The two levels of a tooltip: what is told at a glance, and what waits for the held key (or the setting). */
const lang = JSON.parse(readFileSync(new URL("../lang/en.json", import.meta.url), "utf8"));
const find = key => key.split(".").reduce((node, part) => node?.[part], lang);
const i18n = {lang: "en", has: key => typeof find(key) === "string", localize: key => find(key) ?? key,
  format: (key, data={}) => (find(key) ?? key).replace(/\{(\w+)\}/gu, (_, name) => data[name] ?? "")};
const label = key => i18n.localize(`WILDPATH.PROMPT.Configure.${key}`);

test("an Action says at a glance what it does; how long and its materials wait, but a screen reader reads them too", () => {
  const lines = [[label("Range"), "150 ft."], [label("Damage"), "8~48 Fire"], [label("Duration"), "1 minute"], [label("Materials"), "a ruby"]];
  const odds = [{kind: "attack", name: "Imp", chance: 0.5, rollMode: "advantage", modifier: 5, defense: 15, reasons: [{mode: "advantage", name: "Prone"}]}];
  const given = {name: "Bolt", lines, odds, description: "A long tale.", i18n};
  const short = actionTip({...given, full: false});
  assert.deepEqual([short.lines.filter(line => line.hidden).map(({text}) => text), short.text, short.more], [["1 minute", "a ruby", "Advantage: Prone"], "", true]);
  const full = actionTip({...given, full: true});
  assert.deepEqual([full.lines.some(line => line.hidden), full.text, full.more, full.lines.length], [false, "A long tale.", false, short.lines.length]);
  const template = readFileSync(new URL("../templates/tooltips/action.hbs", import.meta.url), "utf8");
  assert.match(template, /#if line\.hidden\}\}for-readers/u, "hidden from the eye alone");
  assert.match(template, /class="tip-name" aria-hidden="true"/u, "the button names it already");
});

test("an Action whose numbers don't say what it does shows the start of its text; one that can't be used says why instead", () => {
  const given = {name: "Bless", lines: [[label("Range"), "30 ft."]], description: "word ".repeat(60).trim(), i18n, full: false};
  const {text, more} = actionTip(given);
  assert.ok(text.length <= 161 && text.endsWith("word…") && more, text);
  assert.deepEqual([actionTip({...given, reason: "No Action left"}).text, actionTip({...given, reason: "No Action left"}).reason], ["", "No Action left"]);
  assert.ok(actionTip({...given, description: "word ".repeat(900), full: true}).text.length <= 601, "it fits a low screen");
});

test("gear, a condition and a number each keep the rest for the full level, and offer the key only when there is more", () => {
  const facts = [{label: "Armor", text: "Heavy armor"}, {label: "Weight", text: 55, later: true}];
  assert.deepEqual([linesOf(itemTip({name: "Mail", facts, full: false})), itemTip({name: "Mail", facts, full: false}).more, itemTip({name: "Mail", facts, full: true}).more],
    [["Armor: Heavy armor", "(later) Weight: 55"], true, false]);
  assert.equal(itemTip({name: "Rope", description: "Fifty feet.", full: false}).more, false);

  const condition = {name: "Prone", summary: "It lies down.", level: 2, remaining: "1 round", source: "Ogre"};
  const [alone] = conditionTip({conditions: [condition], full: false, i18n}).conditions;
  assert.deepEqual([alone.name, alone.said, linesOf(alone)], ["Prone 2", true, ["It lies down.", "1 round left", "(later) From Ogre"]]);
  const portrait = conditionTip({name: "Imp", conditions: [condition], full: false, i18n});
  assert.deepEqual([portrait.conditions[0].said, linesOf(portrait.conditions[0])], [false, ["(later) It lies down.", "1 round left", "(later) From Ogre"]]);

  const roll = {name: "Might: +3", parts: [{name: "WILDPATH.ABILITIES.Might", value: "+3"}], i18n};
  assert.deepEqual([rollTip({...roll, full: false}).parts, rollTip({...roll, full: false}).more], [[{name: "Might", value: "+3"}], false]);
  const reasons = [{mode: "advantage", name: "Rage"}, {mode: "advantage", name: "Rage"}];
  assert.deepEqual([rollTip({...roll, reasons, full: false}).more, linesOf(rollTip({...roll, reasons, full: true})).length], [true, 1]);
});

test("a description becomes plain text: links by their labels, rolls by their dice, nothing of a secret", () => {
  assert.equal(plainText("<p>Deal [[/r 2d6]] to a @UUID[Actor.x]{Treant}&nbsp;&amp; its kin.</p>"), "Deal 2d6 to a Treant & its kin.");
  assert.equal(plainText('<p>Old.</p><section class="secret" id="s"><section>Cursed</section> twice</section><p>Heavy.</p>'), "Old. Heavy.");
  assert.equal(plainText('<p>Old.</p><section id="s" class="secret revealed">Cursed'), "Old.");
  assert.equal(plainText("<p>It&#x27;s <!-- <b>cursed</b> -->old&#8217;s &lt;b&gt;.</p>"), "It's old\u2019s <b>.", "no comment, and no tag made of its text");
});

test("what gave an effect is told to its creature's owner only of the players' own, to the GM always, to others never", t => {
  const ogre = {name: "Ogre", hasPlayerOwner: false}, ally = {name: "Mira", hasPlayerOwner: true};
  setGlobals(t, {fromUuidSync: uuid => ({"Actor.ogre": ogre, "Actor.mira": ally})[uuid] ?? null});
  const hero = {isOwner: true, effects: [{id: "a", system: {type: "prone"}, origin: "Actor.ogre"}, {id: "b", flags: {wildpath: {conditionEffect: {sourceRef: "uuid:Actor.mira"}}}}]};
  const told = (actor, user) => ["prone", "b"].map(id => effectSourceName(actor, id, user));
  assert.deepEqual([told(hero, {isGM: false}), told(hero, {isGM: true}), told({...hero, isOwner: false}, {isGM: false})], [[null, "Mira"], ["Ogre", "Mira"], [null, null]]);
  // The sheet asks by the effect's own id, one that is off too.
  hero.effects[0].disabled = true;
  assert.deepEqual([effectSourceName(hero, "a", {isGM: true}), effectSourceName(hero, "a", {isGM: false}), effectSourceName(hero, "prone", {isGM: true})], ["Ogre", null, null]);
});

/** Foundry's globals around the tooltips, with an element described by how often it was asked. */
async function shown(t, options) {
  setGlobals(t, {foundry: {applications: {}}, document: {}, window: {},
    game: {i18n, user: {isGM: false}, tooltip: {element: null, activated: 0, activate(element) { this.element = element; this.activated++; }}}});
  const on = {}, foundry = await tips(options);
  const {describeTooltips} = await import("../module/applications/tooltips.mjs");
  const asked = [], tale = {weight: 55};
  describeTooltips({addEventListener: (type, listener) => { (on[type] ??= []).push(listener); }},
    (_element, full) => { asked.push(full); return tale.weight && itemTip({name: "Mail", facts: [{label: "Weight", text: tale.weight, later: true}], full}); });
  return {on, asked, tale, ...foundry};
}

test("a tooltip is worked out when it is pointed at, and the held key shows the rest of the open one until it is let go", async t => {
  const {on, asked, pointAt, press, said, bindings} = await shown(t);
  assert.deepEqual(asked, [], "nothing before");
  assert.deepEqual(bindings.tooltipDetails.editable, [{key: "KeyX"}]);
  const {element, hint} = pointAt(on, {tip: "item"});
  assert.deepEqual([asked, hint, element.dataset.tooltipClass], [[false], "Hold X for more", "wildpath-tip"]);
  assert.equal(press(true), false, "one not open yet is only written, for when it opens");
  assert.deepEqual([said(element).lines[0].hidden, said(element).hint, game.tooltip.activated], [false, null, 0]);
  press(false);
  game.tooltip.element = element;
  assert.equal(press(true), true);
  assert.deepEqual([said(element).lines[0].hidden, game.tooltip.activated], [false, 1]);
  press(false);
  assert.deepEqual([said(element).lines[0].hidden, game.tooltip.activated], [true, 2]);
});

test("a tooltip just left is not opened again by the key, one that has changed is told anew, and nothing is left of one with no more to say", async t => {
  const {on, tale, pointAt, press, said} = await shown(t);
  const {element} = pointAt(on, {tip: "item"});
  game.tooltip.element = element;
  press(true);
  element.hovered = false;
  assert.equal(press(false), false);
  assert.equal(game.tooltip.activated, 1, "it would stay with nothing under the pointer to close it");
  const again = relatedTarget => on.pointerover[0]({type: "pointerover", target: element, relatedTarget});
  tale.weight = 60;
  again(element);
  assert.equal(said(element).lines[0].text, 55, "moving within it works nothing out");
  again(null);
  assert.equal(said(element).lines[0].text, 60);
  tale.weight = 0;
  again(null);
  assert.deepEqual(Object.keys(element.dataset), ["tip"]);
});

test("back on a portrait from a condition in it, the portrait's tooltip opens; not from a picture that keeps its own", async t => {
  const {on, pointAt} = await shown(t);
  const {element} = pointAt(on, {tip: "creature"});
  const glyph = {}, picture = {contains: other => (other === picture) || (other === glyph)};
  Object.assign(element, {contains: other => [element, picture, glyph].includes(other)});
  Object.assign(glyph, {closest: () => element});
  game.tooltip.element = picture;
  on.pointerover[0]({type: "pointerover", target: glyph, relatedTarget: picture});
  assert.equal(game.tooltip.element, picture);
  on.pointerover[0]({type: "pointerover", target: element, relatedTarget: picture});
  assert.equal(game.tooltip.element, element);
});

test("the setting shows everything from the start, and names no key for more", async t => {
  const full = await shown(t, {level: "full"});
  const tip = full.pointAt(full.on, {tip: "item"});
  assert.deepEqual([tip.lines[0].hidden, tip.hint, tip.more], [false, null, false]);
});

test("with the focus on a button, where Foundry runs no keybinding, the key works all the same; not in a text field", async t => {
  const {on, listeners, hooks, pointAt, said, bindings} = await shown(t, {hasFocus: true});
  const {element} = pointAt(on, {tip: "item"});
  const send = (type, inField=false, more={}) => listeners[type]({type, code: "KeyX", key: "x", ctrlKey: false, metaKey: false, shiftKey: false, altKey: false, target: {closest: () => (inField ? {} : null)}, ...more});
  const hidden = () => said(element).lines[0].hidden;
  send("keydown", true);
  assert.equal(hidden(), true, "an x typed is an x");
  send("keydown", false, {ctrlKey: true, shiftKey: false, altKey: false});
  assert.equal(hidden(), true, "Ctrl+X is the browser's");
  send("keydown", false, {ctrlKey: false, shiftKey: false, altKey: false});
  assert.equal(hidden(), false);
  listeners.blur();
  assert.equal(hidden(), true, "the key let go in another window");
  send("keydown");
  send("keyup", true);
  assert.equal(hidden(), true, "the key let go once the focus was in a text field");
  foundry.helpers.interaction.KeyboardManager.translateKey = event => event.key.toUpperCase();
  send("keydown", false, {code: "KeyB"});
  assert.equal(hidden(), false, "the key by its letter, on a keyboard that has it elsewhere");
  send("keyup", false, {code: "KeyB"});
  const detached = {};
  hooks.openDetachedWindow("w", {addEventListener: (type, listener) => { detached[type] = listener; }});
  detached.keydown({type: "keydown", code: "KeyX", key: "x", ctrlKey: false, metaKey: false, shiftKey: false, altKey: false, target: {closest: () => null}});
  assert.equal(hidden(), false, "in a window of its own too");
  detached.blur();
  bindings.tooltipDetails.editable = [];
  assert.equal(pointAt(on, {tip: "item"}).hint, null, "no hint for a key taken off");
});

test("on the sheet: a number's parts, gear and Actions by their rows, and nothing told of an unidentified one", async t => {
  setGlobals(t, {CONFIG: {...globalThis.CONFIG, WILDPATH}, canvas: {}, document: {}, window: {}, game: {i18n, user: {isGM: false}, settings: {get: () => null}}});
  Object.assign(foundry.applications ??= {}, {api: {HandlebarsApplicationMixin: Base => class extends Base {}, ApplicationV2: class {}, DialogV2: class {}},
    sheets: {ActorSheetV2: class { async _onFirstRender() {} }, ItemSheetV2: class {}}, ux: {TextEditor: {implementation: {}}}});
  const {default: Sheet} = await import("../module/applications/actor-sheet.mjs");
  const {default: WildPathActor} = await import("../module/documents/actor.mjs");
  const system = {abilities: {might: {value: 16}}, resources: {action: {value: 1, max: 1}}, defenses: {}, pools: []};
  const actor = Object.assign(Object.create(WildPathActor.prototype), {id: "pia", uuid: "Actor.pia", type: "npc", effects: [], statuses: new Set(), flags: {},
    system, allApplicableEffects: () => [], toObject: () => structuredClone({system})});
  const item = name => { const {type, system, ...rest} = srdItem(name); return {...rest, id: name, uuid: `Item.${name}`, name: rest.name ?? name, type, actor, flags: {},
    system: {active: true, modifiers: [], ruleElements: [], ...system}, toObject: () => structuredClone({system})}; };
  const items = ["chain-mail-", "longsword-", "fireball-"].map(item);
  actor.items = Object.assign(items, {get: id => items.find(entry => entry.id === id)});
  const {pointAt} = await tips();
  const on = {}, sheet = Object.assign(new Sheet(), {actor, element: {addEventListener: (type, listener) => { (on[type] ??= []).push(listener); }}});
  await sheet._onFirstRender({}, {});

  const might = pointAt(on, {tip: "roll", roll: "check.might"});
  assert.deepEqual([might.name, might.parts], ["Might: Roll an ability check +3", [{name: "Might", value: "+3"}]]);
  assert.match(pointAt(on, {tip: "roll", roll: "skill.athletics"}).name, /^Athletics \+3$/u);
  assert.match(pointAt(on, {tip: "roll", roll: "ac"}).name, /^Armor Class \d+$/u);
  const exhaustion = pointAt(on, {tip: "condition", conditionId: "exhaustion"}).conditions[0];
  assert.ok(exhaustion.lines.some(({text}) => text === i18n.localize("WILDPATH.SHEET.StackingHint")));

  const row = id => pointAt(on, {tip: "item"}, {itemId: id});
  assert.deepEqual(linesOf(row("chain-mail-")).slice(0, 3), ["(later) Weight (lb.): 55", "(later) Price (GP): 75", "Armor: Heavy armor"]);
  assert.ok(linesOf(row("fireball-")).some(line => /Damage: 8~48 Fire/u.test(line)));
  for ( const hidden of items ) hidden._source = {system: {identified: false, unidentified: {name: "Old thing"}}};
  assert.ok(!linesOf(row("chain-mail-")).some(line => /Price/u.test(line)), "its price would tell");
  assert.deepEqual((row("fireball-").lines ?? []), []);
});

test("on the turn order and the party frame a creature's conditions are told with it, and each alone", async t => {
  const ends = {id: "prone", system: {type: "prone"}, isTemporary: true, duration: {remaining: 6, label: "1 round"}, origin: "Actor.ogre"};
  const actor = {uuid: "Actor.imp", id: "imp", name: "Imp", img: "", isOwner: true, hasPlayerOwner: true, type: "character", effects: [ends], items: [],
    system: {resources: {health: {value: 5, max: 9}}}, testUserPermission: () => true};
  const turns = [{id: "c1", name: "Imp", isOwner: true, actor}];
  setGlobals(t, {CONFIG: {WILDPATH}, document: {getElementById: () => null}, ResizeObserver: class { observe() {} }, window: {}, Hooks: {on() {}}, canvas: {tokens: {placeables: []}}, fromUuidSync: () => ({name: "Ogre", hasPlayerOwner: false}),
    foundry: {utils: {escapeHTML: text => text}, applications: {api: {HandlebarsApplicationMixin: Base => Base, ApplicationV2: class { async _onFirstRender() {} }}}},
    game: {i18n, user: {isGM: false}, actors: [actor], settings: {get: (_scope, key) => ((key === "foldedBarGroups") ? [] : false)},
      combat: {id: "c", started: true, round: 1, turn: 0, turns, combatant: turns[0], combatants: {get: () => turns[0]}}}});
  const {WildPathCombatCarousel} = await import("../module/applications/combat-carousel.mjs?tips");
  const {pointAt} = await tips();
  const on = {}, carousel = Object.assign(new WildPathCombatCarousel(), {element: {setAttribute() {}, addEventListener: (type, listener) => { (on[type] ??= []).push(listener); }}});
  await carousel._prepareContext();
  await carousel._onFirstRender({}, {});
  const portrait = pointAt(on, {tip: "creature"}, {combatantId: "c1"});
  assert.deepEqual([portrait.name, linesOf(portrait), portrait.lines[0].said], ["Imp", ["HP 5 / 9"], true]);
  const [prone] = portrait.conditions;
  assert.deepEqual([prone.name, linesOf(prone).at(-1)], [i18n.localize(WILDPATH.CONDITIONS.prone.name), "1 round left"], "not who made it so: a player may not know");
  game.user.isGM = true;
  const alone = pointAt(on, {tip: "condition", conditionId: "prone"}, {combatantId: "c1"});
  assert.deepEqual([alone.name, linesOf(alone.conditions[0]).at(-1)], ["", "(later) From Ogre"]);

  const {WildPathPartyFrame} = await import("../module/applications/party-frame.mjs?tips");
  const heard = {}, frame = Object.assign(new WildPathPartyFrame(), {element: {setAttribute() {}, addEventListener: (type, listener) => { (heard[type] ??= []).push(listener); }}});
  await frame._prepareContext();
  await frame._onFirstRender({}, {});
  const member = pointAt(heard, {tip: "creature"}, {uuid: "Actor.imp"});
  assert.deepEqual([member.name, member.conditions.map(linesOf)], ["Imp", [linesOf(alone.conditions[0]).map((line, index) => (index ? line : `(later) ${line}`))]]);
  assert.deepEqual(pointAt(heard, {tip: "condition", conditionId: "prone"}, {uuid: "Actor.imp"}).conditions, alone.conditions);
});
