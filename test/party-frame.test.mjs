import {test} from "node:test";
import assert from "node:assert/strict";
import {partyFrameContext, partyRoster} from "../module/helpers/party-frame-context.mjs";
import {setGlobals} from "./fixtures/restore-globals.mjs";

const conditions = [{id: "prone", name: "Prone", img: "prone.svg"}, {id: "exhaustion", name: "Exhaustion", img: "ex.svg", stacking: true}];
const creature = (uuid, {owner=false, health={value: 15, max: 20}, saves={}, effects=[], ...more}={}) => ({uuid, name: uuid, type: "character", hasPlayerOwner: true,
  isOwner: owner, effects, testUserPermission: (_user, level) => owner || (level === "LIMITED"), system: {resources: {health}, deathSaves: saves}, ...more});
const rowsOf = (actors, options={}) => partyFrameContext({roster: partyRoster(actors, () => []), user: {}, conditions, ...options});

test("a player sees an ally's name, conditions, Hit Points and death saves, and concentration only of their own", () => {
  const down = {health: {value: 0, max: 20}, saves: {successes: 1, failures: 2}, effects: [{system: {type: "exhaustion", level: 2}}]};
  const actors = [creature("own", {...down, owner: true}), creature("ally", down)];
  const marker = {id: "m", img: "aura.svg", name: "Concentrating: Bless", flags: {wildpath: {conditionEffect: {concentration: {}}}}};
  for ( const {effects} of actors ) if ( !effects.includes(marker) ) effects.push(marker);
  const concentrationsOf = () => [{name: "Bless", img: null, markers: ["m"]}];
  const [own, ally] = rowsOf(actors, {concentrationsOf});
  assert.deepEqual([own.deathSaves.successes, own.deathSaves.failures, own.concentrations.length], [1, 2, 1]);
  assert.deepEqual([ally.health, ally.deathSaves.failures, ally.concentrations], [own.health, 2, []]);
  assert.deepEqual(ally.conditions.map(({id, level}) => [id, level]), [["exhaustion", 2]], "as on its Token, but not its concentration's marker");
  assert.ok(rowsOf(actors, {user: {isGM: true}}).every(row => row.health && row.deathSaves), "the GM sees all");
});

test("a player sees no Hit Points of another's creature that is no party character, nor of a character the GM hid", () => {
  const down = {health: {value: 0, max: 20}};
  const shown = (actor, follower=false, user={}) => { const [row] = partyFrameContext({roster: [{actor, follower}], user, conditions}); return [row.health !== null, row.deathSaves !== null]; };
  assert.deepEqual(shown(creature("wolf", down), true), [false, false]);
  const on = (...hidden) => ({...down, getActiveTokens: () => hidden.map(each => ({document: {hidden: each}}))});
  assert.deepEqual([shown(creature("a", on(true))), shown(creature("a", on(true, false))), shown(creature("a", on()))], [[false, false], [true, true], [true, true]]);
  assert.deepEqual([shown(creature("a", {...on(true), owner: true})), shown(creature("a", on(true)), false, {isGM: true})], [[true, true], [true, true]], "its owner and the GM do");
});

test("the bar holds the temporary Hit Points too, whole when they go over the maximum", () => {
  const bar = health => { const [{health: {percent, tempPercent}}] = rowsOf([creature("own", {owner: true, health})]); return [percent, tempPercent]; };
  assert.deepEqual(bar({value: 10, max: 20, temp: 5}), [50, 25]);
  assert.deepEqual(bar({value: 20, max: 20, temp: 5}), [80, 20]);
  assert.deepEqual(rowsOf([creature("standing", {owner: true, saves: {successes: 2, failures: 0}})])[0].deathSaves, null, "death saves only at 0");
});

test("the party stands in the GM's order, each creature a member controls once, below it", () => {
  const [a, b] = [creature("a", {sort: 2}), creature("b", {sort: 1})];
  const wolf = creature("wolf");
  const roster = partyRoster([a, b], () => [wolf, a]);
  assert.deepEqual(roster.map(({actor, follower}) => [actor.uuid, follower]), [["b", false], ["wolf", true], ["a", false]]);
});

/** The frame over a table of `actors`; `heard`: its hooks, `drawn`: how often it was drawn. */
async function table(t, actors, tokens=[]) {
  const heard = {};
  const seen = {drawn: 0, asked: 0, warned: [], panned: [], hidden: 0, wanted: true};
  class ApplicationV2 { rendered = false; async render() { seen.frame = this; this.rendered = true; seen.drawn++; } async close() { this.rendered = false; seen.hidden++; } }
  setGlobals(t, {foundry: {applications: {api: {ApplicationV2, HandlebarsApplicationMixin: Base => Base}}, utils: {escapeHTML: text => text}},
    canvas: {scene: {}, tokens: {placeables: tokens}, animatePan: async at => { seen.panned.push(at); }},
    game: {actors: {*[Symbol.iterator]() { seen.asked++; yield* actors; }}, user: {isGM: false}, i18n: {localize: key => key, format: (key, data) => `${key} ${data.name}`},
      settings: {get: (_scope, key) => ((key === "partyFrame") ? seen.wanted : [])}},
    CONFIG: {WILDPATH: {CONDITIONS: {}}}, ui: {notifications: {warn: text => seen.warned.push(text)}},
    Hooks: {on: (name, run) => { (heard[name] ??= []).push(run); }}});
  const module = await import("../module/applications/party-frame.mjs");
  const settle = () => new Promise(resolve => setTimeout(resolve, 80));
  module.registerPartyFrame();
  for ( const run of heard.canvasReady ) run();
  await settle();
  return {seen, settle, module, tell: async (name, ...args) => { for ( const run of heard[name] ) run(...args); await settle(); }};
}

test("it is drawn when a creature of the party changes, never for another, and looks for the party again only when who is in it may have changed", async t => {
  const hero = creature("hero", {owner: true});
  const {seen, tell} = await table(t, [hero, {...creature("goblin"), hasPlayerOwner: false}]);
  assert.deepEqual([seen.drawn, seen.asked], [1, 1]);
  await tell("updateActor", {uuid: "goblin"}, {system: {}});
  await tell("createActiveEffect", {parent: {uuid: "goblin"}});
  assert.equal(seen.drawn, 1);
  await tell("updateActor", hero, {system: {resources: {}}});
  await tell("createActiveEffect", {parent: {uuid: "sword", parent: hero}});
  assert.deepEqual([seen.drawn, seen.asked], [3, 1]);
  await tell("updateActor", {uuid: "goblin"}, {ownership: {}});
  assert.deepEqual([seen.drawn, seen.asked], [4, 2]);
  await tell("updateToken", {parent: canvas.scene}, {x: 5});
  assert.equal(seen.drawn, 4);
  await tell("updateToken", {parent: canvas.scene}, {name: "Rex"});
  assert.equal(seen.drawn, 5, "a creature goes by its Token's name");
  await tell("createActiveEffect", {parent: {uuid: "goblin"}, flags: {wildpath: {conditionEffect: {concentration: {sourceRef: "actor:hero"}}}}});
  assert.equal(seen.drawn, 6, "what somebody's concentration keeps on another creature");
  seen.wanted = false;
  // Being drawn at that moment, it is not `rendered`; Foundry closes it after.
  seen.frame.rendered = false;
  await tell("updateActor", hero, {system: {}});
  assert.deepEqual([seen.drawn, seen.hidden], [6, 1], "the user turned it off");
});

test("copies of one Actor are told apart by their Tokens' names, whose number a long one keeps", () => {
  const wolf = creature("wolf", {owner: true, token: {name: "Skeleton Warrior (3)"}});
  assert.deepEqual(rowsOf([wolf]).map(({name, stem, mark}) => [name, stem, mark]), [["Skeleton Warrior (3)", "Skeleton Warrior", "(3)"]]);
});

test("a click goes to a creature's Token in sight, and one that is not says so", async t => {
  let selected = 0;
  const token = {visible: true, isOwner: true, center: {x: 5, y: 6}, control: () => { selected++; }};
  const hero = creature("hero", {owner: true, getActiveTokens: () => [token]});
  const {seen, module: {WildPathPartyFrame}} = await table(t, [hero]);
  const frame = new WildPathPartyFrame();
  const click = () => WildPathPartyFrame.DEFAULT_OPTIONS.actions.member.call(frame, {}, {closest: () => ({dataset: {uuid: "hero"}})});
  await click();
  assert.deepEqual([seen.panned, selected, seen.warned], [[{x: 5, y: 6}], 1, []]);
  token.visible = false;
  await click();
  assert.deepEqual([seen.panned.length, seen.warned], [1, ["WILDPATH.PARTY.NotInSight hero"]]);
});

test("what it concentrates on is read from its spell's effects wherever they are, and from its own marker", async t => {
  setGlobals(t, {game: undefined, fromUuidSync: uuid => ((uuid === "Actor.bard.Item.hypnosis") ? {name: "Hypnosis", img: "spell.webp"} : null)});
  const {concentrationsOf} = await import("../module/adapters/foundry-v14-concentration.mjs");
  const i18n = {localize: () => "Concentrating: {area}", format: (_key, {area}) => `Concentrating: ${area}`};
  const kept = (id, by, more={}, flags={}) => ({id, name: id, img: `${id}.svg`, ...more, flags: {wildpath: {...flags, conditionEffect: {concentration: {sourceRef: `actor:${by}`,
    originRef: `uuid:Actor.${by}.Item.hypnosis`}}}}});
  const [bard, cleric, ogre] = ["bard", "cleric", "ogre"].map(id => ({id, uuid: `Actor.${id}`, effects: []}));
  ogre.effects.push(kept("Charmed", "bard"), {id: "p", flags: {wildpath: {conditionEffect: {}}}});
  cleric.effects.push(kept("m", "cleric", {name: "Concentrating: Fog"}, {concentrationMarker: true}));
  const asked = concentrationsOf({actors: [bard, cleric, ogre], scenes: [], i18n});
  assert.deepEqual([bard, cleric, ogre].map(actor => asked(actor).map(({text, img, markers}) => [text, img, markers])),
    [[["Concentrating: Hypnosis", "spell.webp", []]], [["Concentrating: Fog", "m.svg", ["m"]]], []]);
});
