import {test} from "node:test";
import assert from "node:assert/strict";
import {combatCarouselContext, nameParts, sharedLeads} from "../module/helpers/combat-carousel-context.mjs";
import {isPicking, placeLanding} from "../module/applications/area-placement.mjs";
import {restoreGlobals, setGlobals} from "./fixtures/restore-globals.mjs";

const conditions = [{id: "prone", name: "Prone", img: "prone.svg"}, {id: "exhaustion", name: "Exhaustion", img: "ex.svg", stacking: true}];
const creature = (isOwner, value, effects=[]) => ({isOwner, effects, system: {resources: {health: {value, max: 20}}}});
const combat = () => {
  const turns = [
    {id: "hero", name: "Hero", img: "hero.png", initiative: 18, isOwner: true,
      actor: creature(true, 15, [{system: {type: "exhaustion", level: 2}}])},
    {id: "goblin-1", name: "Goblin", initiative: 12, actor: creature(false, 7, [{system: {type: "prone"}}])},
    {id: "goblin-2", name: "Goblin", initiative: 9, actor: creature(false, 20)},
    {id: "ambusher", name: "Ambusher", initiative: 5, hidden: true, actor: creature(false, 20)}
  ];
  return {id: "c", round: 2, turn: 1, turns, combatant: turns[1]};
};

test("a player sees the turn order and public conditions, health only for their own creature, and no hidden combatant", () => {
  const view = combatCarouselContext({combat: combat(), isGM: false, conditions});
  assert.equal(view.round, 2);
  assert.deepEqual(view.turns.map(turn => turn.id), ["hero", "goblin-1", "goblin-2"]);
  assert.deepEqual(view.turns.map(turn => turn.active), [false, true, false]);
  assert.deepEqual(view.turns[0].health, {value: 15, max: 20, percent: 75});
  assert.equal(view.turns[1].health, null, "an enemy's health stays hidden");
  assert.deepEqual(view.turns[0].conditions.map(entry => [entry.id, entry.level]), [["exhaustion", 2]]);
  assert.deepEqual(view.turns[1].conditions.map(entry => entry.id), ["prone"]);
  assert.equal(view.canAdvance, false, "it is the goblin's turn, not the player's");
});

test("a creature this user can't see for its plane is in no turn order of theirs, but in the GM's", () => {
  const fight = combat();
  fight.turns[1].visible = false;
  assert.deepEqual(combatCarouselContext({combat: fight, conditions}).turns.map(turn => turn.id), ["hero", "goblin-2"]);
  assert.equal(combatCarouselContext({combat: fight, isGM: true, conditions}).turns.length, 4);
});

test("the GM sees every combatant with its health, the two Goblins apart, and may end any turn", () => {
  const view = combatCarouselContext({combat: combat(), isGM: true, conditions});
  assert.deepEqual(view.turns.map(turn => turn.id), ["hero", "goblin-1", "goblin-2", "ambusher"]);
  assert.equal(view.turns[3].hidden, true);
  assert.deepEqual(view.turns.slice(1, 3).map(turn => turn.health.value), [7, 20]);
  assert.equal(view.canAdvance, true);
});

test("End Turn asks a player once while their creature's Action is unspent; the next click ends the turn", async t => {
  restoreGlobals(t, "foundry", "game", "CONFIG", "Hooks");
  t.mock.timers.enable({apis: ["Date"], now: 10_000});
  globalThis.foundry = {applications: {api: {HandlebarsApplicationMixin: base => base, ApplicationV2: class { async render() {} }}}};
  globalThis.CONFIG = {WILDPATH: {CONDITIONS: {}}};
  const resources = {action: {value: 1}, bonus: {value: 0}, movement: {value: 15}};
  const hero = {id: "hero", name: "Hero", isOwner: true, actor: {isOwner: true, effects: [], system: {resources}}};
  let ended = 0;
  const fight = {id: "c", started: true, round: 1, turn: 0, turns: [hero], combatant: hero, nextTurn: async () => { ended += 1; }};
  let asks = true;
  globalThis.game = {combat: fight, user: {isGM: false}, settings: {get: () => asks},
    i18n: {lang: "en", localize: key => key.split(".").at(-1), format: (key, data) => `${key.split(".").at(-1)}(${Object.values(data)})`}};
  const {WildPathCombatCarousel} = await import("../module/applications/combat-carousel.mjs");
  const carousel = new WildPathCombatCarousel();
  const click = () => WildPathCombatCarousel.DEFAULT_OPTIONS.actions.next.call(carousel);
  const asking = async () => (await carousel._prepareContext()).asking;
  assert.equal((await carousel._prepareContext()).endTurnText, "Unspent(Action, MovementLeft(15))", "a spent Bonus Action is not listed");
  await click();
  assert.deepEqual([ended, await asking()], [0, true]);
  await click();
  assert.equal(ended, 0, "a double click does not answer the question");
  t.mock.timers.tick(500);
  await click();
  assert.deepEqual([ended, await asking()], [1, false]);
  // An aim still open goes with the turn, or it would keep the next creature's action bar folded.
  const listeners = {addEventListener() {}, removeEventListener() {}};
  const layer = {addHighlightLayer() {}, destroyHighlightLayer() {}, clearHighlightLayer() {}, highlightPosition() {}};
  const notices = [];
  setGlobals(t, {...listeners, canvas: {app: {view: listeners}, interface: {grid: layer}}, ui: {notifications: {info: (text, options) => {
    notices.push(options.permanent);
    return {remove: () => notices.push("gone")};
  }}}});
  const aim = placeLanding({token: {parent: {grid: {}}}, hint: "Where?", landingAt: () => ({ok: false})});
  await click();
  t.mock.timers.tick(500);
  assert.deepEqual([isPicking(), notices], [true, [true]], "what to click is said until it is done");
  await click();
  assert.deepEqual([await aim, isPicking(), notices, ended], [null, false, [true, "gone"], 2]);
  ended = 1;
  // A question left open does not carry to a later turn.
  await click();
  fight.round = 2;
  assert.equal(await asking(), false);
  t.mock.timers.tick(500);
  await click();
  assert.equal(ended, 1, "the new turn asks again");
  // The next creature slid into the place of one that left: its own turn, asked about again.
  await click();
  fight.combatant = {...hero, id: "heroine"};
  assert.equal(await asking(), false);
  fight.combatant = hero;
  assert.equal(await asking(), false, "an ally took the turn and gave it back: asked about afresh");
  // Nothing to ask: no Action left (whatever else is), a GM, the setting off.
  fight.round = 3;
  resources.action.value = 0;
  resources.bonus.value = 1;
  await click();
  assert.equal(ended, 2, "a Bonus Action and movement alone never ask");
  resources.action.value = 1;
  globalThis.game.user.isGM = true;
  await click();
  assert.equal(ended, 3, "a GM");
  globalThis.game.user.isGM = false;
  asks = false;
  await click();
  assert.equal(ended, 4, "the setting off");
});

test("an Item that gives its creature a sense, or a Token come or gone, draws both turn orders again", async t => {
  restoreGlobals(t, "foundry", "game", "CONFIG", "Hooks", "ui");
  t.mock.timers.enable({apis: ["setTimeout", "Date"], now: 10_000});
  let [drawn, tracker] = [0, 0];
  globalThis.foundry = {applications: {api: {HandlebarsApplicationMixin: base => base, ApplicationV2: class { async render() { drawn += 1; } }}}};
  const hooks = {};
  globalThis.Hooks = {on: (name, callback) => { hooks[name] = callback; }};
  globalThis.ui = {combat: {render: () => { tracker += 1; }}};
  const foe = {id: "foe", visible: false};
  globalThis.game = {combat: {id: "c", started: true, turns: [{id: "hero"}, foe]}};
  const {registerCombatCarousel, WildPathCombatCarousel} = await import("../module/applications/combat-carousel.mjs?items");
  registerCombatCarousel();
  t.mock.timers.tick(50);
  assert.deepEqual([drawn, tracker], [1, 0]);
  for ( const [index, hook] of ["createItem", "deleteItem", "updateItem", "createToken", "deleteToken", "updateSetting"].entries() ) {
    foe.visible = !foe.visible;
    hooks[hook]();
    t.mock.timers.tick(50);
    assert.deepEqual([drawn, tracker], [index + 2, index + 1], hook);
  }
  const carousel = new WildPathCombatCarousel();
  let asked = null;
  globalThis.game.combat.goNext = async id => { asked = id; };
  await WildPathCombatCarousel.DEFAULT_OPTIONS.actions.goNext.call(carousel, {}, {closest: () => ({dataset: {combatantId: "hero"}})});
  assert.equal(asked, "hero", "Go next asks for its tile's creature");
  globalThis.game.combat.takeTurn = async id => { asked = `now ${id}`; };
  const now = () => WildPathCombatCarousel.DEFAULT_OPTIONS.actions.takeTurn.call(carousel, {}, {closest: () => ({dataset: {combatantId: "hero"}})});
  await now();
  assert.equal(asked, "hero", "a double click's second click asks nothing: the tiles have traded places");
  t.mock.timers.tick(400);
  await now();
  assert.equal(asked, "now hero");
});

test("the turn order comes to a new turn's creature, and otherwise stays where the user scrolled it", async t => {
  restoreGlobals(t, "foundry", "game", "CONFIG", "Hooks");
  globalThis.foundry = {applications: {api: {HandlebarsApplicationMixin: base => base, ApplicationV2: class { async _onRender() {} async _onFirstRender() {} }}}};
  const combat = {id: "c", started: true, round: 1, turn: 0};
  globalThis.game = {combat};
  const {WildPathCombatCarousel} = await import(`../module/applications/combat-carousel.mjs?scroll`);
  assert.deepEqual(WildPathCombatCarousel.PARTS.carousel.scrollable, [".carousel-turns"], "Foundry keeps its place on a redraw");
  const carousel = new WildPathCombatCarousel();
  const strip = {scrollLeft: 0, getBoundingClientRect: () => ({left: 100, width: 300}),
    querySelector: () => ({getBoundingClientRect: () => ({left: 720 - strip.scrollLeft, width: 60})})};
  carousel.element = {querySelector: () => strip};
  await carousel._onRender({}, {});
  assert.equal(strip.scrollLeft, 500, "its middle in the strip's middle");
  strip.scrollLeft = 40;
  await carousel._onRender({}, {});
  assert.equal(strip.scrollLeft, 40, "the same turn, drawn again");
  // Closed (a Scene with no combat) and opened again in the same turn: a new strip, at its start.
  strip.scrollLeft = 0;
  carousel.element = Object.assign(carousel.element, {addEventListener() {}, setAttribute(name, value) { this[name] = value; }});
  globalThis.game.i18n = {localize: key => key};
  await carousel._onFirstRender({}, {});
  assert.equal(carousel.element["aria-label"], "WILDPATH.CAROUSEL.Label");
  await carousel._onRender({}, {});
  assert.equal(strip.scrollLeft, 500, "opened again");
  strip.scrollLeft = 40;
  combat.turn = 1;
  await carousel._onRender({}, {});
  assert.equal(strip.scrollLeft, 500);
});

test("the keyboard that had a creature go now or next stays on that creature once its button is gone", async t => {
  restoreGlobals(t, "foundry", "game", "CONFIG", "Hooks");
  let focused = null;
  globalThis.foundry = {applications: {api: {HandlebarsApplicationMixin: base => base,
    ApplicationV2: class { _syncPartState(_id, element, _prior, {focus}) { focused = focus && element.querySelector(focus); } }}}};
  const {WildPathCombatCarousel} = await import("../module/applications/combat-carousel.mjs?focus");
  const sync = (names, focus) => {
    focused = null;
    new WildPathCombatCarousel()._syncPartState("carousel", {querySelector: selector => names.find(name => selector === `BUTTON[name="${name}"]`) ?? null}, null, {focus});
    return focused;
  };
  assert.equal(sync(["pan:a", "next:a"], 'BUTTON[name="next:a"]'), "next:a");
  assert.equal(sync(["pan:a"], 'BUTTON[name="next:a"]'), "pan:a");
  assert.equal(sync(["pan:b"], undefined), undefined);
});

test("a HUD button the keyboard focused keeps the canvas's keys away until it loses the focus; a clicked one does not", async () => {
  const {followKeyboardFocus} = await import("../module/applications/hud-focus.mjs");
  const on = {};
  followKeyboardFocus({addEventListener: (type, listener) => { on[type] = listener; }});
  const button = visible => ({dataset: {}, blurred: 0, shown: 0, scrollIntoView() { this.shown += 1; }, matches: selector => visible && (selector === ":focus-visible"), blur() { this.blurred += 1; }});
  const [tabbed, clicked] = [button(true), button(false)];
  for ( const target of [tabbed, clicked] ) on.focusin({target});
  assert.deepEqual([tabbed.dataset, clicked.dataset], [{keyboardFocus: "true"}, {}]);
  assert.deepEqual([tabbed.shown, clicked.shown], [1, 0], "a tile cut by the strip's edge scrolls whole into view");
  let stopped = 0;
  const press = (target, key) => on.keydown({target, key, preventDefault() {}, stopPropagation() { stopped += 1; }});
  press(tabbed, "Tab");
  press(clicked, "Escape");
  assert.deepEqual([stopped, clicked.blurred], [0, 0], "a clicked button's Escape is Foundry's");
  press(tabbed, "Escape");
  assert.deepEqual([stopped, tabbed.blurred], [1, 1], "leaving the strip closes no window");
  // Kept, a mouse click's focus came back at the next redraw as the keyboard's.
  for ( const detail of [1, 0] ) on.click({detail, target: {closest: () => clicked}});
  assert.equal(clicked.blurred, 1, "a mouse click gives the focus up, Enter keeps it");
  on.focusout({target: tabbed});
  assert.deepEqual(tabbed.dataset, {});
});

test("a shortcut gives the HUD the keyboard's focus, whatever its keys, and leaves no mark on a strip that is not shown", async () => {
  const {focusActionBar, focusTurnOrder} = await import("../module/applications/hud-focus.mjs");
  const button = shown => ({dataset: {}, focus() { this.focused = shown; this.marked = this.dataset.keyboardFocus; }, matches(selector) { return (selector === ":focus") && this.focused; }});
  const root = found => ({asked: [], querySelector(selector) { this.asked.push(selector); return found[selector] ?? null; }});
  for ( const [focus, selectors] of [[focusActionBar, ["#wildpath-action-bar [open] :not([hidden]) > .bar-action", "#wildpath-action-bar summary"]],
    [focusTurnOrder, ["#wildpath-combat-carousel .carousel-turn.active button", "#wildpath-combat-carousel button"]]] ) {
    for ( const selector of selectors ) {
      const [shown, hidden] = [button(true), button(false)];
      assert.equal(focus(root({[selector]: shown})), true, selector);
      assert.deepEqual([shown.marked, shown.dataset], ["true", {keyboardFocus: "true"}], "marked before it takes the focus, for its tooltip");
      assert.equal(focus(root({[selector]: hidden})), false);
      assert.deepEqual(hidden.dataset, {});
    }
    assert.equal(focus(root({})), false, "nothing shown: the key is Foundry's");
  }
});

test("the HUD stands above the hotbar, one row high or two", async t => {
  const saved = {ResizeObserver: globalThis.ResizeObserver, document: globalThis.document};
  t.after(() => Object.assign(globalThis, saved));
  const [style, seen] = [{}, []];
  let resized;
  globalThis.document = {body: {style: {setProperty: (name, value) => { style[name] = value; }}}};
  globalThis.ResizeObserver = class { constructor(callback) { resized = callback; } observe(element) { seen.push(element); } };
  const {followHotbar} = await import("../module/applications/hud-focus.mjs?hotbar");
  const hotbar = {offsetHeight: 60};
  followHotbar(hotbar);
  resized([{target: hotbar}]);
  assert.deepEqual([seen, style], [[hotbar], {"--wp-hud-bottom": "96px"}]);
  hotbar.offsetHeight = 128;
  resized([{target: hotbar}]);
  assert.equal(style["--wp-hud-bottom"], "164px");
});

test("every HUD button has a name or an id, by which Foundry gives it the focus back when it is drawn again", async () => {
  const {readFileSync} = await import("node:fs");
  for ( const file of ["action-bar", "combat-carousel"] ) {
    const buttons = readFileSync(new URL(`../templates/hud/${file}.hbs`, import.meta.url), "utf8").match(/<button\b[^>]*?data-action/gu);
    assert.ok(buttons.length);
    for ( const button of buttons ) assert.match(button, / (?:name|id)="/u, button);
  }
});

test("what has a tooltip of its own on a portrait meets the pointer, which Foundry's `button > *` rule keeps from it", async () => {
  const {readFileSync} = await import("node:fs");
  assert.match(readFileSync(new URL("../styles/wildpath.css", import.meta.url), "utf8"),
    /#wildpath-combat-carousel \.carousel-turn > button :is\(\[data-tooltip\], \[data-tooltip-text\]\) \{ pointer-events: auto; \}/u);
});

test("a tooltip shows a creature's or an effect's name as text, not as HTML", async t => {
  const {readFileSync} = await import("node:fs");
  const template = file => readFileSync(new URL(`../templates/hud/${file}.hbs`, import.meta.url), "utf8");
  assert.doesNotMatch(template("combat-carousel"), /data-tooltip="(?:\{\{turn\.name|[^"]*condition\.name)/u);
  assert.doesNotMatch(template("landing-page"), /data-tooltip="[^"]*condition\.name/u);
  restoreGlobals(t, "foundry", "game", "CONFIG", "Hooks");
  globalThis.foundry = {utils: {escapeHTML: text => text.replaceAll("<", "&lt;").replaceAll(">", "&gt;")},
    applications: {api: {HandlebarsApplicationMixin: base => base, ApplicationV2: class {}}}};
  globalThis.CONFIG = {WILDPATH: {CONDITIONS: {}}};
  const flask = {id: "e", name: "Flask <full>", img: "flask.svg", flags: {wildpath: {conditionEffect: {conditionId: "flask"}}}};
  const turns = [{id: "hero", name: "Hero", isOwner: true, actor: creature(true, 15, [flask])}];
  globalThis.game = {user: {isGM: true}, settings: {get: () => false}, i18n: {lang: "en", localize: key => key, format: key => key},
    combat: {id: "c", started: true, round: 1, turn: 0, turns, combatant: turns[0]}};
  const {WildPathCombatCarousel} = await import("../module/applications/combat-carousel.mjs?names");
  const [{conditions: [shown]}] = (await new WildPathCombatCarousel()._prepareContext()).turns;
  assert.equal(shown.name, "Flask <full>", "its tooltip's template escapes it");
});

test("names with the same first words show what tells them apart, and give no hidden creature away", () => {
  assert.deepEqual(sharedLeads(["Goblin Warrior", "Goblin Archer", "Goblin Warrior", "Hilde"]), ["Goblin", "Goblin", "Goblin", ""]);
  assert.deepEqual(sharedLeads(["Goblin", "Goblin Boss"]), ["", "Goblin"], "a name is never cut away whole");
  assert.deepEqual(sharedLeads(["Adult Red Dragon", "Adult Blue Dragon"]), ["Adult", "Adult"]);
  assert.deepEqual(sharedLeads(["Goblin Boss", "Goblin Archer", "Orc Boss", "Orc Archer"]), ["", "", "", ""], "two tiles never both say Boss");
  assert.deepEqual(sharedLeads(["Guard", "Guard"]), ["", ""]);
  const turns = [{id: "w", name: "Goblin Warrior (2)"}, {id: "a", name: "Goblin Archer", hidden: true}];
  const shown = isGM => combatCarouselContext({combat: {id: "c", round: 1, turn: 0, turns}, isGM}).turns.map(({lead, stem, mark}) => [lead, stem, mark]);
  assert.deepEqual(shown(true), [["Goblin", "Warrior", "(2)"], ["Goblin", "Archer", ""]]);
  assert.deepEqual(shown(false), [["", "Goblin Warrior", "(2)"]]);
});

test("a name keeps the mark that tells a creature from others of its kind apart from the rest, which a tile may cut", () => {
  for ( const [name, stem, mark] of [["Goblin Warrior (12)", "Goblin Warrior", "(12)"], ["Guard B", "Guard", "B"], ["Orc #2", "Orc", "#2"],
    ["Sister Maren", "Sister Maren", ""], ["Hilde", "Hilde", ""], ["(1)", "(1)", ""], ["", "", ""]] ) assert.deepEqual(nameParts(name), {stem, mark}, name);
  const [goblin] = combatCarouselContext({combat: {id: "c", round: 1, turn: 0, turns: [{id: "g", name: "Goblin Warrior (2)"}]}}).turns;
  assert.deepEqual([goblin.name, goblin.stem, goblin.mark], ["Goblin Warrior (2)", "Goblin Warrior", "(2)"]);
});

test("who has acted this round shows by its own turn's record: not the creature on its turn, one that waits, or one that joined ahead", () => {
  const ran = (id, turnStarted, more={}) => ({id, flags: {wildpath: {turnStarted, ...more}}});
  const turns = [ran("done", 2), {id: "joined"}, ran("waits", 2, {turnHeld: 2}), ran("now", 2), ran("coming", 1), {...ran("dead", 2), defeated: true}];
  const acted = (round, turn) => combatCarouselContext({combat: {id: "c", round, turn, turns}}).turns.filter(entry => entry.acted).map(({id}) => id);
  assert.deepEqual(acted(2, 3), ["done"]);
  assert.deepEqual([acted(2, 0), acted(1, 1)], [[], ["done"]], "stepped back a turn or a round, those after it have their turns again");
});

test("a tile pointed at or focused highlights its Token on the board, one the user can't see never", async t => {
  restoreGlobals(t, "foundry", "game", "CONFIG", "Hooks");
  globalThis.foundry = {applications: {api: {HandlebarsApplicationMixin: base => base, ApplicationV2: class { async _onFirstRender() {} async _onRender() {} _onClose() {} }}}};
  const seen = [];
  const token = (id, visible=true) => ({object: {visible, _canHover: () => id !== "secret", _onHoverIn: () => seen.push(`+${id}`), _onHoverOut: () => seen.push(`-${id}`)}});
  const tokens = {a: {token: token("a")}, b: {token: token("b")}, unseen: {token: token("unseen", false)}, secret: {token: token("secret")}, elsewhere: {token: {object: null}}};
  globalThis.game = {i18n: {localize: key => key}, settings: {get: () => null}, combat: {combatants: {get: id => tokens[id]}}};
  const {WildPathCombatCarousel} = await import("../module/applications/combat-carousel.mjs?highlight");
  const carousel = new WildPathCombatCarousel();
  const on = {};
  carousel.element = {setAttribute() {}, addEventListener: (type, listener) => { (on[type] ??= []).push(listener); }};
  await carousel._onFirstRender({}, {});
  const send = (type, id) => { for ( const listener of on[type] ) listener({type, target: {dataset: {}, matches: () => false, closest: () => (id ? {dataset: {combatantId: id}, matches: () => false} : null)}}); };
  for ( const id of ["a", "a", "b", "unseen", "secret", "elsewhere"] ) send("mouseover", id);
  assert.deepEqual(seen.splice(0), ["+a", "-a", "+b", "-b"]);
  send("focusin", "a");
  send("focusout", "a");
  send("mouseover", "b");
  carousel._onClose({});
  assert.deepEqual(seen.splice(0), ["+a", "-a", "+b", "-b"], "nothing stays lit");
  send("focusin", "a");
  const tiles = ["a"];
  carousel.element.querySelector = selector => tiles.find(id => selector === `[data-combatant-id="${id}"]`) ?? null;
  await carousel._onRender({}, {});
  assert.deepEqual(seen.splice(0), ["+a"], "a redraw keeps it");
  tiles.pop();
  await carousel._onRender({}, {});
  assert.deepEqual(seen.splice(0), ["-a"], "its tile gone, so is its light");
  send("mouseover", "a");
  tokens.a.token.object.destroyed = true;
  send("mouseleave");
  assert.deepEqual(seen, ["+a"], "a Token gone from the board is left alone");
});

test("everyone's concentration shows in the turn order, though its spell's effects are on others", async t => {
  restoreGlobals(t, "foundry", "game", "CONFIG", "fromUuidSync");
  globalThis.foundry = {applications: {api: {HandlebarsApplicationMixin: base => base, ApplicationV2: class {}}}};
  globalThis.CONFIG = {WILDPATH: {CONDITIONS: {}}};
  globalThis.fromUuidSync = () => null;
  const kept = by => ({id: by, name: `Held by ${by}`, img: "x.svg", flags: {wildpath: {conditionEffect: {concentration: {sourceRef: `actor:${by}`}}}}});
  const bard = {id: "bard", uuid: "Actor.bard", hasPlayerOwner: true, effects: [kept("ogre")]};
  const ogre = {id: "ogre", uuid: "Actor.ogre", hasPlayerOwner: false, effects: [kept("bard")]};
  const turns = [bard, ogre].map(actor => ({id: actor.id, name: actor.id, actor}));
  globalThis.game = {combat: {id: "c", started: true, round: 1, turn: 0, turns, combatant: turns[0]}, settings: {get: () => false}, actors: [bard, ogre], scenes: [],
    i18n: {lang: "en", localize: key => key, format: (_key, {area}) => `Concentrating: ${area}`}};
  const {WildPathCombatCarousel} = await import("../module/applications/combat-carousel.mjs?concentration");
  const seen = async isGM => {
    game.user = {id: "u", isGM};
    return (await new WildPathCombatCarousel()._prepareContext()).turns.map(turn => turn.conditions.map(({name}) => name).filter(name => name.startsWith("Conc")));
  };
  for ( const isGM of [false, true] ) assert.deepEqual(await seen(isGM), [["Concentrating: Held by bard"], ["Concentrating: Held by ogre"]]);
});
