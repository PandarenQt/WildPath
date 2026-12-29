import {test} from "node:test";
import assert from "node:assert/strict";
import {encounterDifficulty, experienceOf, levelForXp, xpForLevel, xpForThreat} from "../module/helpers/encounters.mjs";
import {askAndAward, awardButton, combatAward, combatDifficulty, offerAward, recordFallen, removeDeleted} from "../module/applications/encounters.mjs";

test("2024 XP: by Challenge Rating, a party's budgets by level, and levels by XP", () => {
  assert.deepEqual([xpForThreat(0.25), xpForThreat(1), xpForThreat(5), xpForThreat(30)], [50, 200, 1800, 155000]);
  const four = encounterDifficulty({levels: [3, 3, 3, 3], threats: [1, 1, 0.5]});
  assert.deepEqual([four.xp, four.budgets, four.difficulty], [500, {low: 600, moderate: 900, high: 1600}, "low"]);
  assert.equal(encounterDifficulty({levels: [3, 3, 3, 3], threats: [3, 0.5, 0.5]}).difficulty, "moderate");
  assert.equal(encounterDifficulty({levels: [1], threats: [5]}).difficulty, "beyond");
  assert.deepEqual([levelForXp(0), levelForXp(299), levelForXp(300), levelForXp(355000), xpForLevel(5)], [1, 1, 2, 20, 6500]);
});

test("a combat's difficulty and award: its hostile creatures against its player characters, its defeated foes split", () => {
  const pc = (name, level) => ({actor: {name, type: "character", hasPlayerOwner: true, system: {details: {level}}}, token: {disposition: 1}});
  const foe = (threat, defeated) => ({actor: {type: "npc", system: {details: {threat}}, statuses: new Set()}, token: {disposition: -1}, defeated});
  const combat = {combatants: [pc("Ana", 3), pc("Bo", 3), foe(1, true), foe(2, false), foe(0.5, true)]};
  assert.equal(combatDifficulty(combat).xp, 750);
  assert.deepEqual([combatAward(combat).xp, combatAward(combat).each], [300, 150], "only the defeated count");
  assert.equal(combatDifficulty({combatants: [pc("Ana", 3)]}), null);
  // Taken alive: knocked out at 1 Hit Point (2024), or stable at 0 (2014); one merely Unconscious is not defeated.
  const alive = (health, extra) => { const taken = foe(2, false); Object.assign(taken.actor, extra); taken.actor.system.resources = {health: {value: health}}; return taken; };
  const unconscious = originRef => ({effects: [{id: "e", flags: {wildpath: {conditionEffect: {originRef}}}}]});
  const award = taken => combatAward({combatants: [pc("Ana", 3), taken]}).xp;
  const stable = {flags: {wildpath: {stableSince: {atZero: true}}}};
  assert.deepEqual([award(alive(1, unconscious("item:action:knocked-out"))), award(alive(0, stable)), award(alive(1, unconscious("item:action:sleep"))),
    award(alive(5, stable))], [450, 450, 0, 0]);
  // A copy of a character (a summon) adds no budget and takes no share (Q137 (f)).
  const copy = pc("Ana (Simulacrum)", 3);
  copy.actor.system.companion = {kind: "summon", controllers: []};
  const joined = {combatants: [...combat.combatants, copy]};
  assert.deepEqual([combatDifficulty(joined).budgets, combatAward(joined).each], [combatDifficulty(combat).budgets, 150]);
});

test("a character's XP counts from its level: made at level 5, it reaches level 6 after 7,500 more", async t => {
  const hero = (level, xp, name="Ana") => ({name, uuid: `Actor.${name}`, type: "character", hasPlayerOwner: true, system: {details: {level, xp}},
    async update(changes) { this.system.details.xp = changes["system.details.xp"]; }});
  assert.deepEqual([experienceOf(hero(5, 0)), experienceOf(hero(5, 9000)), experienceOf(hero(1))], [6500, 9000, 0]);
  const saved = Object.fromEntries(["game", "foundry", "ChatMessage", "fromUuid", "document"].map(key => [key, globalThis[key]]));
  t.after(() => Object.assign(globalThis, saved));
  const cards = [];
  const said = [];
  const warned = [];
  let answer = {};
  let form = "";
  globalThis.game = {actors: [], user: {isGM: true, id: "gm"}, users: {activeGM: {id: "gm"}}, settings: {get: () => "xp"},
    i18n: {localize: key => key, format: (key, data) => `${key} ${data.names}`}};
  globalThis.foundry = {applications: {api: {DialogV2: {input: async config => { form = config.content; return (typeof answer === "function") ? answer() : answer; }}}},
    utils: {escapeHTML: text => text}};
  globalThis.ChatMessage = {getWhisperRecipients: () => [{id: "gm"}], create: async data => {
    if ( !data.flags ) return said.push(data.content);
    const card = {...data, author: {isGM: true}, async update(changes) { this.flags.wildpath.xpAward.given = changes["flags.wildpath.xpAward.given"]; }};
    cards.push(card);
  }};
  const ana = hero(5, 0);
  const bo = hero(1, 0, "Bo");
  globalThis.game.actors = [ana, bo];
  globalThis.fromUuid = async uuid => globalThis.game.actors.find(actor => actor.uuid === uuid) ?? null;
  const ui = {notifications: {warn: text => warned.push(text), error: text => warned.push(text)}};
  const fight = xp => ({combatants: [{actor: ana, token: {disposition: 1}}], flags: {wildpath: {fallen: {gone: xp}}}});
  await offerAward(fight(7400));
  await offerAward(fight(100));
  assert.deepEqual([cards.map(card => [card.flags.wildpath.xpAward, card.whisper]), ana.system.details.xp],
    [[[{xp: 7400, members: ["Actor.Ana"], given: false}, ["gm"]], [{xp: 100, members: ["Actor.Ana"], given: false}, ["gm"]]], 0], "offered, not given");
  // Closed, it waits; opened again, its amount and its party are filled in and can be changed.
  answer = null;
  await askAndAward({card: cards[0], ui});
  assert.match(form, /name="xp" min="0" step="1" value="7400".*character\.0" checked> Ana.*character\.1"> Bo/su);
  answer = {xp: 7400, "character.0": true};
  await askAndAward({card: cards[0], ui});
  answer = {xp: 200, "character.0": true, "character.1": true};
  await askAndAward({card: cards[1], ui});
  assert.deepEqual([ana.system.details.xp, bo.system.details.xp], [14000, 100]);
  assert.deepEqual(said, ["<p>WILDPATH.ENCOUNTER.Awarded Ana</p>", "<p>WILDPATH.ENCOUNTER.Awarded Ana, Bo WILDPATH.ENCOUNTER.LevelUp Ana</p>"]);
  // Given once, whoever presses again; another GM's press while the form is open too.
  await askAndAward({card: cards[1], ui});
  await offerAward(fight(50));
  answer = () => { cards[2].flags.wildpath.xpAward.given = true; return {xp: 50, "character.0": true}; };
  await askAndAward({card: cards[2], ui});
  assert.deepEqual([ana.system.details.xp, warned.splice(0)], [14000, Array(2).fill("WILDPATH.ENCOUNTER.Given")]);
  // A write that fails gives nobody any, and the card can be used again.
  await offerAward(fight(50));
  const broken = bo.update;
  bo.update = async () => { throw new Error("refused"); };
  answer = {xp: 50, "character.0": true, "character.1": true};
  const {error} = console;
  console.error = () => {};
  try { await askAndAward({card: cards[3], ui}); } finally { console.error = error; }
  bo.update = broken;
  assert.deepEqual([ana.system.details.xp, warned.splice(0), cards[3].flags.wildpath.xpAward.given], [14000, ["WILDPATH.ENCOUNTER.Failed"], false]);
  // The tool without a card: every player character ticked, any amount.
  answer = {xp: 1, "character.0": true, "character.1": true};
  await askAndAward({ui});
  assert.match(form, /value="".*character\.0" checked> Ana.*character\.1" checked> Bo/su);
  assert.deepEqual(warned.splice(0), ["WILDPATH.ENCOUNTER.Nothing"]);
  globalThis.game.settings.get = () => "milestone";
  await askAndAward({ui});
  assert.deepEqual(warned, ["WILDPATH.ENCOUNTER.Milestones"]);
  // The card's button: a GM's, on a GM's card, off once given.
  globalThis.document = {createElement: () => ({addEventListener() {}})};
  const buttons = message => { const made = []; awardButton(message, {append: button => made.push(button)}); return made.map(button => button.disabled); };
  assert.deepEqual([buttons(cards[3]), buttons(cards[0]), buttons({...cards[3], author: {isGM: false}})], [[false], [true], []]);
  globalThis.game.user.isGM = false;
  assert.deepEqual(buttons(cards[3]), []);
});

test("a defeated foe whose Token is deleted still gives its XP, once; a living, replaced or summoned one gives none", async () => {
  const scene = {id: "scene"};
  const token = (id, {dead=true, disposition=-1, companion}={}) => ({id, parent: scene, disposition,
    actor: {type: "npc", system: {details: {threat: 5}, companion}, statuses: new Set(dead ? ["dead"] : [])}});
  const pc = {tokenId: "ana", sceneId: "scene", actor: {name: "Ana", type: "character", hasPlayerOwner: true, system: {details: {level: 5}}}, token: {disposition: 1}};
  const run = async (tokens, {options={}, defeated=false, gm="gm"}={}) => {
    // As the hook finds it: the Combatant still there, its Token already gone from the Scene.
    const combat = {combatants: [pc, ...tokens.map(({id}) => ({tokenId: id, sceneId: "scene", token: null, actor: null, defeated}))], flags: {wildpath: {fallen: {}}},
      async update(changes) { await null; for ( const [path, xp] of Object.entries(changes) ) this.flags.wildpath.fallen[path.split(".").at(-1)] = xp; }};
    const game = {user: {isGM: true, id: "gm"}, users: {activeGM: {id: gm}}, combats: [combat]};
    await Promise.all([...tokens, ...tokens].map(entry => recordFallen(entry, options, game)));
    combat.combatants = [pc];
    return combat;
  };
  assert.equal(combatAward(await run([token("a"), token("b")])).xp, 3600, "two deleted together, each once");
  assert.equal(combatAward(await run([token("a", {dead: false})], {defeated: true})).xp, 1800, "marked defeated in the tracker");
  const taken = token("a", {dead: false});
  taken.actor.effects = [{id: "e", flags: {wildpath: {conditionEffect: {originRef: "item:action:knocked-out"}}}}];
  assert.equal(combatAward(await run([taken])).xp, 1800, "knocked out");
  for ( const [name, tokens, options] of [["living", [token("a", {dead: false})]], ["friendly", [token("a", {disposition: 1})]],
    ["summoned", [token("a", {companion: {kind: "summon"}})]], ["moved to another Scene", [token("a")], {options: {replacements: {a: "Scene.b.Token.a"}}}],
    ["on another client", [token("a")], {gm: "other"}]] ) assert.equal(combatAward(await run(tokens, options)).xp, 0, name);
  const left = await run([token("a")]);
  left.combatants.push({tokenId: "a", token: null, actor: token("a").actor});
  assert.equal(combatAward(left).xp, 1800, "its Combatant left behind without a Token");
  const undone = await run([token("a")]);
  undone.combatants.push({tokenId: "a", token: {disposition: -1}, actor: token("a").actor});
  assert.equal(combatAward(undone).xp, 1800, "its deletion undone");
});

test("a deleted Token's Combatant leaves a combat tied to a Scene, where Foundry 14.369 keeps it", async () => {
  const run = async ({scene={id: "s"}, options={}, gm="gm"}={}) => {
    const removed = [];
    const combat = {scene, combatants: [["c1", "a", "s"], ["c2", "a", "other"], ["c3", "b", "s"]].map(([id, tokenId, sceneId]) => ({id, tokenId, sceneId})),
      async deleteEmbeddedDocuments(_type, ids) { removed.push(...ids); },
      async updateEmbeddedDocuments(_type, updates) { removed.push(...updates); }};
    await removeDeleted({id: "a", parent: {id: "s"}}, options, {user: {isGM: true, id: "gm"}, users: {activeGM: {id: gm}}, combats: [combat]});
    return removed;
  };
  assert.deepEqual(await run(), ["c1"]);
  assert.deepEqual(await run({scene: null}), [], "Foundry deletes it itself");
  assert.deepEqual(await run({options: {replacements: {a: "Scene.b.Token.n"}}}), [{_id: "c1", sceneId: "b", tokenId: "n"}], "moved to another Scene");
  assert.deepEqual(await run({gm: "other"}), [], "the active GM alone");
});
