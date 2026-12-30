import {test} from "node:test";
import assert from "node:assert/strict";
import {setGlobals} from "./fixtures/restore-globals.mjs";
import {inFight} from "../module/adapters/foundry-v14-creature-tokens.mjs";
import {createFoundryFights, hostileTargets, suggestedSurprised, SURPRISE_QUERY} from "../module/adapters/foundry-v14-fights.mjs";
import {askFight, askSurprised} from "../module/applications/fight-offer.mjs";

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
    scene.tokens.set(key, {id: key, uuid: `Scene.${id}.Token.${key}`, name: key, hidden, disposition: pc ? 1 : side, actor, actorId: actor.id, actorLink: pc, parent: scene,
      x: x * 100, y: 0, width: 1, height: 1, elevation: 0, flags: {wildpath: flags}});
  }
  return scene;
}
const fighterOf = (token, initiative=null) => ({id: `c-${token.id}`, name: token.name, initiative, hidden: token.hidden, tokenId: token.id, sceneId: token.parent.id,
  actorId: token.actorId, actor: token.actor, token});

/** One client of a world: its user, the settings and fights given. */
function world({scene, fighters=[], settings={}, user="gm", started=false}={}) {
  const combat = {id: "fight", started, scene, joined: [], async join(tokens) { this.joined.push(...tokens.map(({id}) => id)); }, flags: {wildpath: {}}, combatants: collection(fighters),
    async setFlag(_scope, key, value) { this.flags.wildpath[key] = value; }};
  const users = {gm: {id: "gm", isGM: true, queried: [], async query(...args) { this.queried.push(args); return true; }}};
  const game = {user: {id: user, hasPermission: () => true}, users: {activeGM: users.gm}, combats: collection([combat]),
    settings: {get: (_scope, key) => ({suggestSurprise: true, joinFights: true, offerFights: true, joinAlliesRadius: 0, rulesVersion: "2024", ...settings})[key]}, i18n: {localize: key => key, format: key => key}};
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

/** A completed Action's state: whom it attacked, forced to save, damaged, and gave an effect or healing. */
function used(source, {attacked=[], saved=[], damaged=[], given=[], healing=[], metadata={}, skipped=[]}={}) {
  const target = tokenId => ({tokenId});
  return {source: {tokenRef: source}, actionDefinition: {healing, metadata}, results: {
    attackResolution: {results: [...attacked.map(id => ({ok: true, hit: false, target: target(id)})), ...skipped.map(id => ({ok: true, code: "TARGET_SKIPPED", target: target(id)}))]},
    saveResolution: {results: saved.map(id => ({ok: true, success: true, target: target(id)}))}},
  mutationPlans: [...damaged.map(id => ({type: "durabilityDamage", target: target(id), plan: {ok: true, amount: 3}})),
    ...given.map(id => ({type: "conditionEffect", levels: 1, target: {id: `token:s.${id}`, target: target(id)}}))]};
}

test("hostile: an attack that misses, a save forced, damage to anyone, an effect given to the other side; not help, nor what no creature did", () => {
  const scene = sceneOf({ann: {pc: true}, bo: {pc: true}, orc: {}, villager: {side: 0}});
  const hostile = parts => hostileTargets(used("ann", parts), scene.tokens.get("ann")).map(({id}) => id).join(" ");
  assert.equal(hostile({attacked: ["orc"]}), "orc");
  assert.equal(hostile({saved: ["orc"], damaged: ["orc", "bo", "villager", "ann"]}), "orc bo villager", "each once, and not its own creature");
  assert.equal(hostile({given: ["orc", "bo", "villager"]}), "orc", "a blessing on a friend or a bystander is help");
  assert.equal(hostile({given: ["orc"], healing: [{}]}), "");
  assert.equal(hostile({skipped: ["orc"]}), "");
  assert.equal(hostile({damaged: ["orc"], metadata: {sourceless: true}}), "");
  assert.equal(hostile({saved: ["orc"], damaged: ["orc"], metadata: {laid: true}}), "", "a trap it set, sprung");
  assert.equal(hostile(), "");
});

/** Who joins the fight between `fighting` as `source` completes an Action. */
async function drawn(creatures, fighting, source, parts, {settings, started=true, user, others=[], riderOf, gm=true}={}) {
  const scene = sceneOf(creatures);
  const {game, combat} = world({scene, settings, started, user, fighters: fighting.map(id => fighterOf(scene.tokens.get(id)))});
  others.forEach((id, index) => { const other = {id: `other${index}`, started: false, combatants: collection([fighterOf(scene.tokens.get(id))])}; game.combats.set(other.id, other); });
  if ( !gm ) game.users.activeGM = null;
  await createFoundryFights({game, ask: {}, fromUuid: id => scene.tokens.get(id) ?? null, riderOf: token => scene.tokens.get(riderOf?.[token.id])})
    .afterResolution({state: used(source, parts)});
  return combat.joined.join(" ");
}
const PLACE = {ann: {pc: true}, orc: {}, bo: {pc: true}, wolf: {}, villager: {side: 0}};

test("whoever acts against one in the fight joins it, and whoever one in it strikes; the fight's own and the helped don't", async () => {
  const fighting = ["ann", "orc"];
  assert.equal(await drawn(PLACE, fighting, "wolf", {attacked: ["ann"]}), "wolf");
  assert.equal(await drawn(PLACE, fighting, "ann", {saved: ["orc", "villager", "wolf"]}), "villager wolf");
  assert.equal(await drawn(PLACE, fighting, "bo", {given: ["ann"], healing: [{}]}), "", "a healer from outside");
  assert.equal(await drawn(PLACE, fighting, "ann", {given: ["bo"]}), "");
  assert.equal(await drawn(PLACE, fighting, "ann", {attacked: ["orc"]}), "");
  assert.equal(await drawn(PLACE, fighting, "bo", {attacked: ["wolf"]}), "", "a quarrel none of the fight is in");
});

test("nobody joins with the setting off, no GM, on a player's client or in a fight not begun", async () => {
  const run = options => drawn(PLACE, ["ann", "orc"], "wolf", {attacked: ["ann"]}, options);
  assert.equal(await run({settings: {joinFights: false}}), "");
  assert.equal(await run({gm: false}), "");
  assert.equal(await run({user: "ann"}), "");
  assert.equal(await run({started: false}), "");
});

test("objects, vehicles, the dead, creatures without a turn of their own and those of another fight don't join; a mount's rider does", async () => {
  const definition = {id: "call", summon: {}};
  const place = {...PLACE, door: {details: {type: "object"}}, cart: {type: "vehicle"}, corpse: {statuses: ["dead"]}, pet: {side: 1, controllers: ["Actor.ann"]},
    elsewhere: {}, horse: {}, rider: {}, lurker: {hidden: true}, spirit: {flags: {summon: {actionId: "call", summoner: "Actor.ann"}}, items: [{system: {definition}}]}};
  const strike = (...attacked) => drawn(place, ["ann", "orc"], "ann", {attacked}, {others: ["elsewhere"], riderOf: {horse: "rider"}});
  assert.equal(await strike("door", "cart", "corpse", "pet", "elsewhere"), "");
  assert.equal(await strike("horse", "rider"), "rider");
  assert.equal(await strike("lurker"), "lurker", "one the GM has hidden (join copies that)");
});

/** `pet` is commanded by ann, `spirit` acts on her turn as her summon, the horse is ridden by her; none has a place in the order. */
const FOLLOWERS = {...PLACE, pet: {side: 1, controllers: ["Actor.ann"]}, horse: {side: 1}, spirit: {side: 1, flags: {summon: {actionId: "call", casterUuid: "Actor.ann"}}}};
/** `fromUuidSync` finds ann, whose Action "call" summons without a turn. */
function callsSpirits(t) {
  setGlobals(t, {fromUuidSync: uuid => ((uuid === "Actor.ann") ? {uuid, items: [{system: {definition: {id: "call", summon: {initiative: "none"}}}}]} : null)});
}

test("a creature acting on another's turn draws in as that one does: who it strikes and who strikes it", async t => {
  callsSpirits(t);
  for ( const follower of ["pet", "spirit", "horse"] ) {
    const options = {riderOf: {horse: "ann"}};
    assert.equal(await drawn(FOLLOWERS, ["ann", "orc"], follower, {attacked: ["wolf"]}, options), "wolf", `${follower} strikes`);
    assert.equal(await drawn(FOLLOWERS, ["ann", "orc"], "wolf", {attacked: [follower]}, options), "wolf", `${follower} is struck`);
  }
  assert.equal(await drawn(FOLLOWERS, ["bo", "orc"], "orc", {attacked: ["spirit"]}), "ann", "its summoner, outside the fight");
});

test("a fight is offered over a creature that acts on another's turn, however far that one is", async t => {
  callsSpirits(t);
  const far = {ann: {pc: true, x: 90, statuses: ["unconscious"]}, spirit: {...FOLLOWERS.spirit, x: 0}, orc: {x: 2}};
  const {use, listed} = peace(far);
  assert.equal(await use("orc", {attacked: ["spirit"]}), 1);
  assert.equal(listed(), "orc ann");
  assert.equal(await peace(far, {combats: [{fighters: ["ann"]}]}).use("spirit", {attacked: ["orc"]}), 0, "the GM is setting up its summoner's fight");
});

test("a creature with two linked Tokens is listed once", async () => {
  const run = peace({ann: {pc: true}, twin: {pc: true}, orc: {}});
  const [ann, twin] = ["ann", "twin"].map(id => run.scene.tokens.get(id));
  Object.assign(twin, {actor: ann.actor, actorId: ann.actorId});
  await run.use("orc", {attacked: ["ann", "twin"]});
  assert.equal(run.asked[0].fighters.length, 2);
});

test("a secret creature is on the hostile side; whoever acted is not Surprised by its own Action", async () => {
  const {use, listed} = peace({ann: {pc: true}, spy: {side: -2, statuses: ["invisible"]}});
  assert.equal(await use("ann", {attacked: ["spy"]}), 1);
  assert.deepEqual([listed(), listed("surprised")], ["ann spy", ""], "ann strikes at one she can't see");
});

test("a fight since the GM declined one lifts the quiet", async () => {
  const {use, game, scene} = peace(CAVE, {answer: () => null});
  await use("ann", {attacked: ["orc"]});
  game.combats.set("run", {id: "run", started: true, scene: {id: "s"}, combatants: collection([fighterOf(scene.tokens.get("wolf"))])});
  assert.equal(await use("ann", {attacked: ["orc"]}), 1);
  game.combats.delete("run");
  assert.equal(await use("ann", {attacked: ["orc"]}), 2);
});

test("the allies' radius: those on the side of one who joined, within it, and never by default", async () => {
  // One square apart is 10 feet: wolf at 30 feet from ann, the pack at 50 and 90.
  const place = {ann: {pc: true, x: 0}, orc: {x: 2}, wolf: {x: 6}, near: {x: 10}, far: {x: 18}, bo: {pc: true, x: 7}, villager: {side: 0, x: 8}};
  const run = joinAlliesRadius => drawn(place, ["ann", "orc"], "ann", {attacked: ["wolf"]}, {settings: {joinAlliesRadius}});
  assert.equal(await run(0), "wolf");
  assert.equal(await run(20), "wolf near");
  assert.equal(await run(60), "wolf near far");
  assert.equal(await drawn(place, ["ann", "orc"], "ann", {attacked: ["orc"]}, {settings: {joinAlliesRadius: 60}}), "", "nobody joined, so no allies");
});

test("a linked creature is in a fight by any of its Tokens or by none; an unlinked one only by its own", () => {
  const combat = {combatants: [{tokenId: null, sceneId: null, actorId: "hero"}, {tokenId: "g1", sceneId: "s", actorId: "goblin"}]};
  const token = (id, actorId, actorLink) => ({id, actorId, actorLink, parent: {id: "s"}});
  assert.deepEqual([token("h2", "hero", true), token("g1", "goblin", false), token("g2", "goblin", false)].map(each => inFight(each, combat)), [true, true, false]);
});

/** A Scene with no fight, and what the GM is asked as `source` completes an Action; `answer` gives the window's answer. */
function peace(creatures, {settings, combats=[], answer=({fighters, surprised}) => ({fighters: fighters.map(({id}) => id), surprised: surprised.map(({id}) => id)}), user, riderOf}={}) {
  const scene = Object.assign(sceneOf(creatures), {name: "Cave"});
  const {game} = world({scene, settings, user});
  const log = [];
  const combatOf = data => {
    const combat = {id: `fight${game.combats.size}`, active: data.active === true, started: false, flags: data.flags ?? {wildpath: {}}, scene: data.scene ? {id: data.scene} : null, combatants: collection(data.combatants ?? []),
      async setFlag(_scope, key, value) { this.flags.wildpath[key] = value; },
      async activate() { this.active = true; log.push("activate"); },
      async join(tokens) {
        const entering = tokens.filter(token => !inFight(token, this));
        log.push(`join ${entering.map(({id, actor}) => `${id}${actor.statuses.has("surprised") ? "*" : ""}`).join(" ")}`);
        for ( const token of entering ) this.combatants.set(token.id, fighterOf(token, 10));
      },
      async startCombat() { this.started = true; log.push("start"); }};
    game.combats.set(combat.id, combat);
    return combat;
  };
  game.combats.clear();
  game.time = {worldTime: 1000};
  for ( const data of combats ) combatOf({...data, combatants: (data.fighters ?? []).map(id => fighterOf(scene.tokens.get(id)))}).started = data.started ?? false;
  const asked = [];
  const fights = createFoundryFights({game, fromUuid: id => scene.tokens.get(id) ?? null, riderOf: token => scene.tokens.get(riderOf?.[token.id]),
    createCombat: async data => { log.push("create"); return combatOf(data); },
    ask: {fight: async offer => { asked.push(offer); return answer(offer); }, surprised: () => assert.fail("no second window")}});
  const use = async (source, parts, between=() => {}) => {
    const event = {state: used(source, parts)};
    const offer = await fights.prepare(event);
    between(scene);
    await fights.afterResolution(event, offer);
    return asked.length;
  };
  return {scene, game, fights, asked, log, use, listed: (key="fighters") => asked.at(-1)[key].map(({id}) => id).join(" ")};
}
// Ten feet apart each.
const CAVE = {ann: {pc: true}, bo: {pc: true}, orc: {}, wolf: {}, villager: {side: 0}};

test("a hostile Action between the sides asks once whether a fight starts, with everyone near or aware; it starts with those ticked", async () => {
  const {use, asked, listed, log, game} = peace(CAVE);
  assert.equal(await use("ann", {attacked: ["orc"]}), 1);
  assert.deepEqual([asked[0].name, asked[0].scene, listed(), listed("surprised")], ["ann", "Cave", "ann orc bo wolf", ""]);
  assert.deepEqual(log, ["create", "join ann orc bo wolf", "start"]);
  const [fight] = [...game.combats];
  assert.deepEqual([fight.scene, fight.active, fight.flags.wildpath], [{id: "s"}, true, {surpriseAsked: true}]);
  assert.equal(await use("wolf", {attacked: ["bo"]}), 1, "a fight runs now");
});

test("the GM's choice: only those ticked join, and those Surprised are so before they roll", async () => {
  const {use, log, scene} = peace({ann: {pc: true, statuses: ["invisible"]}, orc: {}, wolf: {}},
    {answer: ({surprised}) => { assert.deepEqual(surprised.map(({id}) => id), ["orc", "wolf"]); return {fighters: ["ann", "orc"], surprised: ["orc", "wolf"]}; }});
  // The attack ends Invisible: they were unaware as it was made.
  await use("ann", {attacked: ["orc"]}, () => scene.tokens.get("ann").actor.statuses.clear());
  assert.deepEqual(log, ["create", "join ann orc*", "start"]);
  assert.equal(scene.tokens.get("wolf").actor.toggled, 0, "one left out of the fight");
});

test("no offer: no enemy among its targets, an object, no creature's doing, the setting off, a player's client", async () => {
  const quiet = async (source, parts, options) => (await peace({...CAVE, dummy: {details: {type: "object"}}}, options).use(source, parts));
  assert.equal(await quiet("ann", {attacked: ["bo"]}), 0);
  assert.equal(await quiet("ann", {attacked: ["villager"]}), 0);
  assert.equal(await quiet("ann", {attacked: ["dummy"]}), 0);
  assert.equal(await quiet("ann", {given: ["bo"], healing: [{}]}), 0);
  assert.equal(await quiet("ann", {damaged: ["orc"], metadata: {sourceless: true}}), 0);
  assert.equal(await quiet("ann", {attacked: ["orc"]}, {settings: {offerFights: false}}), 0);
  assert.equal(await quiet("ann", {attacked: ["orc"]}, {user: "ann"}), 0);
  assert.equal(await quiet("ann", {attacked: ["orc"]}), 1);
});

test("no offer once the last enemy is dead, and a dead target is left out", async () => {
  const kill = scene => scene.tokens.get("orc").actor.statuses.add("dead");
  assert.equal(await peace({ann: {pc: true}, orc: {}}).use("ann", {damaged: ["orc"]}, kill), 0);
  const {use, listed} = peace(CAVE);
  await use("ann", {damaged: ["orc"]}, kill);
  assert.equal(listed(), "ann bo wolf");
});

test("a declined fight keeps that Scene quiet for ten minutes of world time, or until a Scene is activated", async () => {
  for ( const answer of [() => null, () => ({fighters: [], surprised: []})] ) {
    const {use, log, game, fights} = peace(CAVE, {answer});
    const strike = () => use("ann", {attacked: ["orc"]});
    assert.deepEqual([await strike(), await strike(), log], [1, 1, []]);
    game.time.worldTime += 599;
    assert.equal(await strike(), 1);
    game.time.worldTime += 1;
    assert.equal(await strike(), 2);
    assert.equal(await strike(), 2);
    fights.onSceneActivated();
    assert.equal(await strike(), 3);
  }
});

test("a GM who sets fights up by hand is left alone; the fight they made meanwhile, or an empty one, is used", async () => {
  const strike = async options => { const run = peace(CAVE, options); return [await run.use("ann", {attacked: ["orc"]}), run.log, run]; };
  assert.equal((await strike({combats: [{fighters: ["orc"]}]}))[0], 0, "one begun with the target");
  assert.equal((await strike({combats: [{scene: "s", fighters: ["villager"], started: true}]}))[0], 0, "one running on the Scene");
  const [, , planned] = await strike({combats: [{scene: "s", fighters: ["wolf"]}]});
  assert.equal(planned.listed(), "ann orc bo", "the wolf waits for another fight");
  const [, empty, {game}] = await strike({combats: [{scene: "s"}]});
  assert.deepEqual([empty, game.combats.size], [["activate", "join ann orc bo wolf", "start"], 1]);
  // Added and started from the tracker while the window was open.
  let run;
  const all = ({fighters}) => ({fighters: fighters.map(({id}) => id), surprised: []});
  run = peace(CAVE, {combats: [{scene: "s"}], answer: offer => { const [combat] = run.game.combats; combat.combatants.set("ann", fighterOf(run.scene.tokens.get("ann"), 4)); combat.started = true; return all(offer); }});
  await run.use("ann", {attacked: ["orc"]});
  assert.deepEqual(run.log, ["join orc bo wolf"], "nobody twice, and not started again");
});

test("two Actions at once open one window; one that notices nothing and is far off is not listed; a mount is listed by its rider", async () => {
  let answer;
  const waiting = peace({ann: {pc: true, x: 0}, orc: {x: 2}, sleeper: {x: 40, statuses: ["unconscious"]}, guard: {x: 40}, dozer: {x: 5, statuses: ["unconscious"]}, horse: {x: 3}, rider: {x: 3}, lurker: {hidden: true, x: 4}},
    {answer: () => new Promise(resolve => { answer = resolve; }), riderOf: {horse: "rider"}});
  const both = [waiting.use("ann", {attacked: ["orc"]}), waiting.use("orc", {attacked: ["ann"]})];
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(waiting.asked.length, 1);
  assert.equal(waiting.listed(), "ann orc guard dozer rider lurker");
  assert.deepEqual(waiting.asked[0].fighters.filter(({hidden}) => hidden).map(({id}) => id), ["lurker"]);
  answer(null);
  await Promise.all(both);
});

test("the offer's window has a list of who fights and, where someone is Surprised, one of those", async t => {
  const shown = [];
  setGlobals(t, {game: {i18n: {localize: key => key, format: (key, data) => `${key} ${Object.values(data).join(" ")}`}}, foundry: {utils: {escapeHTML: text => text.replaceAll("<", "&lt;")},
    applications: {api: {DialogV2: {wait: async options => {
      shown.push(options.content);
      const form = new FormData();
      form.append("fighters", "1");
      return form;
    }}}}}});
  const rows = [{id: "1", name: "Ann", hidden: false}, {id: "2", name: "Rat", hidden: false}];
  assert.deepEqual(await askFight({name: "<Ann>", scene: "Cave", fighters: rows, surprised: []}), {fighters: ["1"], surprised: []});
  assert.doesNotMatch(shown[0], /name="surprised"|<Ann>/u);
  await askFight({name: "Ann", scene: "Cave", fighters: rows, surprised: [rows[1]]});
  assert.match(shown[1], /name="surprised" value="2" checked/u);
});
