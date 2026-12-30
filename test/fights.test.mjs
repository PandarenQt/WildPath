import {test} from "node:test";
import assert from "node:assert/strict";
import {setGlobals} from "./fixtures/restore-globals.mjs";
import {createFoundryFights, suggestedSurprised, SURPRISE_QUERY} from "../module/adapters/foundry-v14-fights.mjs";
import {askSurprised} from "../module/applications/fight-offer.mjs";

/** Foundry's Collection iterates its values. */
class Collection extends Map { [Symbol.iterator]() { return this.values(); } }
const collection = entries => new Collection(entries.map(entry => [entry.id, entry]));

/** A Scene with its Tokens: `{<id>: {side, pc, hidden, statuses, type, details, immune, x, ...}}`. One square is 5 feet. */
function sceneOf(creatures, id="s") {
  const scene = {id, grid: {distance: 5, size: 100, type: 1}, tokenVision: false, tokens: collection([])};
  for ( const [key, {side=-1, pc=false, hidden=false, statuses=[], type, details={}, immune=[], x=scene.tokens.size * 2, flags={}, items=[], controllers, senses={}}] of Object.entries(creatures) ) {
    const actor = {id: `a-${key}`, uuid: `Actor.${key}`, name: key, type: type ?? (pc ? "character" : "npc"), hasPlayerOwner: pc, statuses: new Set(statuses), items, effects: [],
      system: {details, senses, ...(controllers ? {companion: {controllers}} : {})}, getConditionImmunities: () => immune, toggled: 0,
      async toggleCondition(status) { this.toggled += 1; this.statuses.add(status); }};
    scene.tokens.set(key, {id: key, uuid: `Scene.${id}.Token.${key}`, name: key, hidden, disposition: pc ? 1 : side, actor, actorId: actor.id, parent: scene,
      x: x * 100, y: 0, width: 1, height: 1, elevation: 0, flags: {wildpath: flags}});
  }
  return scene;
}
const fighterOf = (token, initiative=null) => ({id: `c-${token.id}`, name: token.name, initiative, hidden: token.hidden, tokenId: token.id, sceneId: token.parent.id,
  actorId: token.actorId, actor: token.actor, token});

/** One client of a world: its user, the settings and fights given. */
function world({scene, fighters=[], settings={}, user="gm", started=false}={}) {
  const combat = {id: "fight", started, scene, flags: {wildpath: {}}, combatants: collection(fighters),
    async setFlag(_scope, key, value) { this.flags.wildpath[key] = value; }};
  const users = {gm: {id: "gm", isGM: true, queried: [], async query(...args) { this.queried.push(args); return true; }}};
  const game = {user: {id: user, hasPermission: () => true}, users: {activeGM: users.gm}, combats: collection([combat]),
    settings: {get: (_scope, key) => ({suggestSurprise: true, rulesVersion: "2024", ...settings})[key]}, i18n: {localize: key => key, format: key => key}};
  return {game, combat, gm: users.gm};
}
const names = fighters => fighters.map(({id}) => id.slice(2)).join(" ");

test("those who notice no hostile creature are suggested as Surprised: each side alike, never the neutral, immune, dead or objects", () => {
  const scene = sceneOf({ann: {pc: true}, bo: {pc: true, senses: {truesight: 60}}, wary: {pc: true, immune: ["surprised"]}, already: {pc: true, statuses: ["surprised"]},
    lurker: {statuses: ["invisible"]}, bystander: {side: 0}, corpse: {statuses: ["dead"]}, door: {details: {type: "object"}}, cart: {side: 1, type: "vehicle"}});
  const fighters = [...scene.tokens].map(token => fighterOf(token));
  assert.equal(names(suggestedSurprised(fighters)), "ann", "the one that can't see the Invisible lurker; the lurker sees the party");
  assert.equal(names(suggestedSurprised(fighters.filter(({id}) => id !== "c-lurker"))), "", "nobody hostile, so nothing to notice");
});

test("a Token the GM has hidden is unnoticed, a sleeper notices nothing, and one hostile creature noticed is enough", () => {
  const scene = sceneOf({ann: {pc: true}, sleeper: {pc: true, statuses: ["unconscious"]}, ambusher: {hidden: true}});
  const fighters = () => [...scene.tokens].map(token => fighterOf(token));
  assert.equal(names(suggestedSurprised(fighters())), "ann sleeper");
  scene.tokens.set("scout", {...sceneOf({scout: {}}).tokens.get("scout"), parent: scene, x: 900});
  assert.equal(names(suggestedSurprised(fighters())), "sleeper");
  // A hostile combatant without a Token: nobody can tell who notices it.
  assert.equal(names(suggestedSurprised([...fighters().filter(({id}) => id !== "c-scout"), {id: "c-x", actor: {type: "npc", prototypeToken: {disposition: -1}, statuses: new Set()}}])), "");
});

test("the GM is asked once, before the first roll; those left ticked are Surprised, and nobody rolls meanwhile", async () => {
  const scene = sceneOf({ann: {pc: true}, bo: {pc: true}, ambusher: {hidden: true}});
  const [ann, bo] = ["ann", "bo"].map(id => scene.tokens.get(id).actor);
  const {game, combat} = world({scene, fighters: [...scene.tokens].map(token => fighterOf(token))});
  const [asked, order] = [[], []];
  let answer;
  const fights = createFoundryFights({game, ask: {surprised: rows => { asked.push(rows); return new Promise(resolve => { answer = resolve; }); }}});
  const rolls = [fights.beforeInitiative(combat), fights.handleSurprise({combatId: "fight"})].map((roll, index) => roll.then(() => order.push(index)));
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual([asked, order], [[[{id: "c-ann", name: "ann", hidden: false}, {id: "c-bo", name: "bo", hidden: false}]], []], "one window for two rolling at once");
  answer(["c-bo"]);
  await Promise.all(rolls);
  assert.deepEqual([ann.toggled, bo.toggled, order.length], [0, 1, 2]);
  bo.statuses.clear();
  await fights.beforeInitiative(combat);
  assert.equal(asked.length, 1, "never twice in one fight");
});

test("no window: the setting off, a fight begun, one Surprised by hand, nobody to list; closed gives nobody the condition", async () => {
  const run = async (change={}, creatures={}) => {
    const scene = sceneOf({ann: {pc: true}, ambusher: {hidden: true}, ...creatures});
    const {game, combat} = world({scene, fighters: [...scene.tokens].map(token => fighterOf(token)), ...change});
    let asked = 0;
    await createFoundryFights({game, ask: {surprised: async () => { asked += 1; return null; }}}).beforeInitiative(combat);
    assert.equal(scene.tokens.get("ann").actor.toggled, 0);
    return asked;
  };
  assert.equal(await run(), 1);
  assert.equal(await run({settings: {suggestSurprise: false}}), 0);
  assert.equal(await run({started: true}), 0);
  assert.equal(await run({}, {cid: {pc: true, statuses: ["surprised"]}}), 0);
  assert.equal(await run({}, {scout: {}}), 0);
});

test("one that has rolled can't be Surprised under the 2024 rules, and can under the 2014 rules", async () => {
  const listed = async rulesVersion => {
    const scene = sceneOf({ann: {pc: true}, bo: {pc: true}, ambusher: {hidden: true}});
    const {game, combat} = world({scene, settings: {rulesVersion}, fighters: [...scene.tokens].map(token => fighterOf(token, (token.id === "ann") ? 12 : null))});
    let rows = [];
    // It rolls while the window is open.
    const surprised = async asked => { rows = asked.map(({name}) => name); combat.combatants.get("c-bo").initiative = 3; return asked.map(({id}) => id); };
    await createFoundryFights({game, ask: {surprised}}).beforeInitiative(combat);
    return [rows, ["ann", "bo"].map(id => scene.tokens.get(id).actor.toggled)];
  };
  assert.deepEqual(await listed("2024"), [["bo"], [0, 0]]);
  assert.deepEqual(await listed("2014"), [["ann", "bo"], [1, 1]]);
});

test("a player's roll waits for the active GM's answer; with no GM it goes on at once", async () => {
  const scene = sceneOf({ann: {pc: true}, ambusher: {hidden: true}});
  const {game, combat, gm} = world({scene, user: "ann", fighters: [...scene.tokens].map(token => fighterOf(token))});
  const fights = createFoundryFights({game, ask: {surprised: () => assert.fail("a player is never asked")}});
  await fights.beforeInitiative(combat);
  assert.deepEqual(gm.queried.map(([name, data]) => [name, data]), [[SURPRISE_QUERY, {combatId: "fight"}]]);
  gm.query = async () => { throw new Error("gone"); };
  await fights.beforeInitiative(combat);
  game.users.activeGM = null;
  await fights.beforeInitiative(combat);
  assert.equal(await fights.handleSurprise({combatId: "fight"}), true, "asked of a client that is no longer the active GM's");
});

test("the window lists each creature ticked, says which the GM has hidden, and writes names as text", async t => {
  const shown = [];
  setGlobals(t, {game: {i18n: {localize: key => key, format: (key, {name}) => `${key} ${name}`}}, foundry: {utils: {escapeHTML: text => text.replaceAll("<", "&lt;")},
    applications: {api: {DialogV2: {wait: async options => { shown.push(options.content); return null; }}}}}});
  assert.equal(await askSurprised([{id: "1", name: "Bob <the Bold>", hidden: false}, {id: "2", name: "Rat", hidden: true}]), null, "closed");
  assert.match(shown[0], /value="1" checked> Bob &lt;the Bold><\/label>/u);
  assert.match(shown[0], /value="2" checked> WILDPATH\.FIGHT\.Hidden Rat/u);
});
