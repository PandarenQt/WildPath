import {useQuenchFixtures} from "./fixtures.mjs";
import {TURN_RECOVERY_CODES, getCombatTurnStartLifecycleEvents} from "../../helpers/combat.mjs";

const TURN_EVENT_TIMEOUT = 20000;

/**
 * On the active GM, Combat#_manageTurnEvents awaits the whole turn-event workflow, including
 * WildPathCombat#_onStartTurn and everything it awaits, before calling `combatTurnChange`. That
 * hook is therefore the completion signal for a real transition. Register it before advancing.
 */
function turnEventsSettled(combat) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      Hooks.off("combatTurnChange", id);
      reject(new Error(`combatTurnChange did not fire for Combat ${combat.id} within ${TURN_EVENT_TIMEOUT}ms`));
    }, TURN_EVENT_TIMEOUT);
    const id = Hooks.on("combatTurnChange", (changed, prior, current) => {
      if (changed.id !== combat.id) return;
      clearTimeout(timer);
      Hooks.off("combatTurnChange", id);
      resolve({prior, current});
    });
  });
}

async function transition(combat, advance) {
  const settled = turnEventsSettled(combat);
  await advance();
  return settled;
}

export function registerCombatTests(quench) {
  quench.registerBatch("wildpath.combat", context => {
    const {describe,it,assert} = context;
    describe("Real WildPath managed Combat turn start on an unlinked Token (GM)", function () {
      this.timeout(60000);
      const fixtures = useQuenchFixtures(context);

      async function encounter({name="combat", baseSystem={}, type="character"}={}) {
        const base = await fixtures.createActor({name:`${name} base`,type,system:baseSystem});
        const scene = await fixtures.createScene({name});
        const token = await fixtures.createToken(scene, base, {name});
        const combat = await fixtures.createCombat(scene, [token]);
        const combatant = combat.combatants.find(entry => entry.tokenId === token.id);
        assert.exists(combatant,"Combat fixture must embed the Token's Combatant");
        return {base, scene, token, actor:token.actor, combat, combatant};
      }
      function liveToken({scene, token}) {
        const document = game.scenes.get(scene.id)?.tokens.get(token.id);
        assert.exists(document,"Fixture Token must remain persisted in its Scene");
        assert.exists(document.actor,"Persisted unlinked Token must still expose its synthetic Actor");
        return document;
      }
      function baseSource({base}) {
        const document = game.actors.get(base.id);
        assert.exists(document,"Base world Actor must remain persisted");
        return document.toObject(true).system;
      }
      const deltaSource = token => token.delta.toObject(true);
      const deltaValue = (token, path) => foundry.utils.getProperty(deltaSource(token), path);
      /**
       * startCombat is itself a real transition into round 1, turn 0 and already invokes
       * _onStartTurn once. Cases set their degraded pre-state afterwards so the recovery under
       * test is the one driven by Combat#nextTurn.
       */
      async function begin(enc) {
        const change = await transition(enc.combat, () => enc.combat.startCombat({askInitiative:false}));
        assert.equal(enc.combat.round,1,"startCombat must reach round 1");
        assert.equal(enc.combat.turn,0,"startCombat must reach turn 0");
        assert.strictEqual(enc.combat.combatant,enc.combatant,"The fixture Combatant must hold the current turn");
        return change;
      }
      async function advance(enc) {
        const change = await transition(enc.combat, () => enc.combat.nextTurn());
        assert.equal(change.current.round,enc.combat.round,"combatTurnChange must report the committed round");
        assert.equal(enc.combat.round,2,"A single-Combatant nextTurn must wrap into round 2");
        assert.equal(enc.combat.turn,0,"The wrapped turn must return to the fixture Combatant");
        assert.strictEqual(enc.combat.combatant,enc.combatant,"The fixture Combatant must be the incoming Combatant");
        return change;
      }

      it("builds an unlinked Token whose synthetic Actor persists through ActorDelta independently of its base Actor", async function () {
        const enc = await encounter({name:"fixture"});
        const {base, token, actor, combat, combatant} = enc;
        assert.isFalse(token.actorLink,"Fixture Token must be unlinked");
        assert.isTrue(actor.isToken,"Synthetic Actor must report isToken");
        assert.notStrictEqual(actor,base,"Synthetic Actor must not be the base world Actor instance");
        assert.strictEqual(actor.parent,token,"Synthetic Actor parent must be its TokenDocument");
        assert.instanceOf(actor,CONFIG.Actor.documentClass,"Synthetic Actor must use WildPathActor");
        assert.instanceOf(token.delta,foundry.documents.ActorDelta,"Unlinked Token must own an ActorDelta");
        assert.equal(actor.id,base.id,"V14 synthetic Actors share the base Actor id");
        assert.notEqual(actor.uuid,base.uuid,"Synthetic and base Actors must have distinct UUIDs");
        assert.match(actor.uuid,/^Scene\..+\.Token\..+\.Actor\./u,"Synthetic UUID must be Token-scoped");
        assert.instanceOf(combat,CONFIG.Combat.documentClass,"Combat must use WildPathCombat");
        assert.lengthOf(combat.turns,1,"Combat fixture must contain exactly one turn");
        assert.strictEqual(combatant.token,token,"Combatant must resolve the fixture Token");
        assert.strictEqual(combatant.actor,actor,"Combatant must resolve the synthetic Actor, not the base Actor");
        assert.equal(combatant.actorId,base.id,"Combatant actorId must reference the base Actor id");
        assert.equal(actor.getResource("health").value,10,"Synthetic Actor must inherit the base schema default");
        const baseBefore = baseSource(enc).resources.health;
        await actor.update({"system.resources.health.value":7});
        const live = liveToken(enc);
        assert.equal(live.actor.toObject(true).system.resources.health.value,7,"Synthetic source must reflect the update");
        assert.equal(live.actor.getResource("health").value,7,"Synthetic update must survive preparation");
        assert.equal(deltaValue(live,"system.resources.health.value"),7,"The override must persist in the ActorDelta source");
        assert.deepEqual(baseSource(enc).resources.health,baseBefore,"Synthetic updates must not reach the base world Actor");
      });

      it("Combat#nextTurn restores built-in turn resources on the synthetic Actor through WildPathCombat#_onStartTurn", async function () {
        const enc = await encounter({name:"turn recovery",baseSystem:{resources:{action:{value:0},movement:{value:20}}}});
        await begin(enc);
        await enc.actor.update({"system.resources.action.value":0,"system.resources.bonus.value":0,
          "system.resources.reaction.value":0,"system.resources.movement.value":5});
        const pre = liveToken(enc).actor.toObject(true).system.resources;
        assert.deepEqual([pre.action.value,pre.bonus.value,pre.reaction.value,pre.movement.value],[0,0,0,5],
          "Degraded pre-state must persist on the synthetic Actor before the transition");
        assert.equal(baseSource(enc).resources.movement.value,20,"Base Actor keeps its own movement before the transition");
        await advance(enc);
        const live = liveToken(enc);
        for (const [id,maximum] of [["action",1],["bonus",1],["reaction",1],["movement",30]]) {
          assert.equal(live.actor.toObject(true).system.resources[id].value,maximum,`${id} must persist restored in synthetic source`);
          assert.equal(live.actor.getResource(id).value,maximum,`${id} must survive preparation`);
          assert.equal(live.actor.getResource(id).max,maximum,`${id} maximum must be unchanged by recovery`);
          assert.equal(deltaValue(live,`system.resources.${id}.value`),maximum,`${id} recovery must persist in the ActorDelta`);
        }
        const base = baseSource(enc).resources;
        assert.equal(base.movement.value,20,"Unlinked Token recovery must not mutate the base world Actor's movement");
        assert.equal(base.action.value,0,"Unlinked Token recovery must not mutate the base world Actor's action");
      });

      it("Combat#nextTurn restores a custom turn pool through the synthetic Actor's ActorDelta without disturbing its neighbor", async function () {
        // An NPC: a character also keeps a Heroic Inspiration pool, and this test counts every pool.
        const enc = await encounter({name:"custom pools",type:"npc"});
        await begin(enc);
        await enc.actor.update({"system.pools":[
          {id:"quench-neighbor",label:"QA neighbor",base:2,bonus:0,value:2,recovery:"none"},
          {id:"quench-turn",label:"QA turn pool",base:6,bonus:1,value:1,recovery:"turn"}
        ]});
        const before = liveToken(enc).actor.toObject(true).system.pools;
        assert.lengthOf(before,2,"Both custom pools must persist on the synthetic Actor");
        assert.equal(before[1].value,1,"Target pool must start below its maximum");
        assert.equal(enc.actor.getResource("quench-turn").max,7,"Target pool maximum must prepare from base and bonus");
        await advance(enc);
        const live = liveToken(enc);
        const after = live.actor.toObject(true).system.pools;
        assert.lengthOf(after,2,"Turn recovery must retain the full pool array");
        assert.deepEqual(after.map(pool => pool.id),before.map(pool => pool.id),"Turn recovery must preserve pool ordering");
        assert.deepEqual(after[0],before[0],"Neighboring non-turn pool must be untouched");
        assert.deepEqual(after[1],{...before[1],value:7},"Only the target pool value may change, without prepared fields");
        assert.equal(live.actor.getResource("quench-turn").value,7,"Restored pool value must survive preparation");
        assert.equal(live.actor.getResource("quench-turn").max,7,"Recovery must not inflate the pool maximum");
        const delta = deltaValue(live,"system.pools");
        assert.isArray(delta,"ActorDelta must carry the whole replaced pool array");
        assert.lengthOf(delta,2,"ActorDelta pool array must keep both entries");
        assert.equal(delta[0].id,"quench-neighbor","ActorDelta must preserve the neighbor at index 0");
        assert.equal(delta[1].value,7,"ActorDelta must persist the restored target value");
        assert.notProperty(delta[1],"modifierBonus","Prepared modifierBonus must never enter ActorDelta source");
        assert.deepEqual(baseSource(enc).pools,[],"Base world Actor must not receive the synthetic pools");
      });

      it("a 2014 Lair Action comes back at the top of the round, once a round", async function () {
        const scene = await fixtures.createScene({name:"lair"});
        const quick = await fixtures.createActor({name:"lair quick",type:"npc"});
        const dragon = await fixtures.createActor({name:"lair dragon",type:"npc",system:{pools:[]}});
        await dragon.createEmbeddedDocuments("Item",[{name:"Lair",type:"feature",system:{active:true,ruleElements:[{schemaVersion:1,
          id:"lair-actions",type:"GrantResource",data:{resourceId:"lair-action",label:"Lair Action",maximum:1,recovery:"none",
            refillsAtInitiative:100}}]}}]);
        await dragon.recordsSettled?.();
        const quickToken = await fixtures.createToken(scene,quick,{name:"quick",x:100,y:100});
        const dragonToken = await fixtures.createToken(scene,dragon,{name:"dragon",x:300,y:100});
        const combat = await fixtures.createCombat(scene,[quickToken,dragonToken]);
        await combat.setInitiative(combat.combatants.find(entry => entry.tokenId === quickToken.id).id,25);
        await combat.setInitiative(combat.combatants.find(entry => entry.tokenId === dragonToken.id).id,10);
        const lair = () => game.scenes.get(scene.id).tokens.get(dragonToken.id).actor.system.pools.find(pool => pool.id === "lair-action");
        const spend = async () => {
          const actor = game.scenes.get(scene.id).tokens.get(dragonToken.id).actor;
          await actor.update({"system.pools":actor.toObject(true).system.pools.map(pool => (pool.id === "lair-action" ? {...pool,value:0} : pool))});
        };
        const before = new Set(game.messages.map(message => message.id));
        try {
          await spend();
          assert.equal(lair().value,0);
          await transition(combat, () => combat.startCombat({askInitiative:false}));
          assert.equal(combat.combatant.tokenId,quickToken.id,"initiative 25 goes first");
          assert.equal(lair().value,1,"the top of the round, before anyone: its Lair Action is back");
          const told = () => game.messages.some(message => !before.has(message.id) && message.content.includes("dragon")
            && message.content.includes("Lair Action"));
          for ( let tries = 0; (tries < 20) && !told(); tries++ ) await new Promise(resolve => setTimeout(resolve, 100));
          assert.isTrue(told(),"the GM is told who may take one");
          await spend();
          await transition(combat, () => combat.nextTurn());
          assert.equal(combat.combatant.tokenId,dragonToken.id);
          assert.equal(lair().value,0,"later in the round: not again");
          await transition(combat, () => combat.nextTurn());
          assert.equal(lair().value,1,"the next round's top brings it back");
        } finally {
          await ChatMessage.deleteDocuments(game.messages.filter(message => !before.has(message.id)).map(message => message.id));
        }
      });

      it("Combat#nextTurn leaves non-turn resources and pools unchanged", async function () {
        const enc = await encounter({name:"non-turn"});
        await begin(enc);
        await enc.actor.update({"system.resources.health.value":4,"system.resources.reaction.value":0,
          "system.pools":[{id:"quench-rest",label:"QA rest pool",base:3,bonus:0,value:0,recovery:"shortRest"}]});
        const before = liveToken(enc).actor.toObject(true).system;
        assert.equal(before.resources.health.value,4,"Health pre-state must persist");
        await advance(enc);
        const live = liveToken(enc);
        const after = live.actor.toObject(true).system;
        assert.equal(after.resources.health.value,4,"health (recovery none) must not be restored at turn start");
        assert.equal(live.actor.getResource("health").value,4,"Prepared health must match unchanged source");
        assert.deepEqual(after.pools,before.pools,"A shortRest pool must be untouched by turn recovery");
        assert.equal(live.actor.getResource("quench-rest").value,0,"Prepared shortRest pool must remain empty");
        assert.equal(after.resources.reaction.value,1,"reaction (recovery turn) must restore in the same transition");
      });

      it("Combat#nextTurn dispatches the persisted Bleeding turn-start Trigger exactly once on the synthetic Actor", async function () {
        const definition = CONFIG.WILDPATH.CONDITIONS.bleeding;
        const trigger = definition?.ruleElements?.find(rule => rule.type === "Trigger" && rule.data?.event === "turn.started");
        assert.exists(trigger,"Bleeding must currently define a turn.started Trigger RuleElement");
        const payload = trigger.data.payload;
        assert.equal(payload.type,"durabilityChange","Bleeding must currently use a durabilityChange payload");
        assert.equal(payload.changeType,"damage","Bleeding must currently deal damage");
        assert.equal(payload.resourceId,"health","Bleeding must currently target health");
        assert.equal(payload.amount?.type,"constant","This case reads the configured constant amount rather than hardcoding it");
        const damage = payload.amount.value;
        assert.isAbove(damage,0,"Configured Bleeding damage must be positive for this case to observe it");

        const enc = await encounter({name:"bleeding"});
        await begin(enc); // Round 1 starts without Bleeding, so the only dispatch under test is the nextTurn one.
        const effect = await enc.actor.toggleCondition("bleeding");
        assert.exists(effect,"Production condition API must apply Bleeding to the synthetic Actor");
        assert.strictEqual(effect.parent,enc.actor,"Bleeding effect must embed in the synthetic Actor");
        assert.lengthOf(effect.toObject(true).system.ruleElements,1,"Status conversion must persist the Bleeding Trigger");
        const health = liveToken(enc).actor.toObject(true).system.resources.health.value;
        assert.equal(liveToken(enc).actor.getResource("health").value,health,"Applying Bleeding must not itself deal damage");

        const observed = [];
        const hookId = Hooks.on("updateActor",(updated,changed) => {
          if (updated.uuid === enc.actor.uuid) observed.push(foundry.utils.deepClone(changed));
        });
        try {
          await advance(enc);
        } finally {
          Hooks.off("updateActor",hookId);
        }
        const live = liveToken(enc);
        const diagnostics = `synthetic Actor updates observed during the transition: ${JSON.stringify(observed)}`;
        assert.equal(live.actor.toObject(true).system.resources.health.value,health-damage,
          `Bleeding must deal exactly ${damage} once at turn start (not zero, not twice); ${diagnostics}`);
        assert.equal(live.actor.getResource("health").value,health-damage,"Prepared health must match the single dispatch");
        assert.equal(deltaValue(live,"system.resources.health.value"),health-damage,"The consequence must persist in the ActorDelta");
        assert.equal(baseSource(enc).resources.health.value,10,"Bleeding on the synthetic Actor must not damage the base world Actor");
        const persistedEffect = live.actor.effects.get(effect.id);
        assert.exists(persistedEffect,"Bleeding has no duration and must survive its own turn-start dispatch");
        assert.equal(persistedEffect.system.type,"bleeding","Surviving effect must still be the Bleeding condition");
        assert.equal(live.actor.getResource("action").value,1,"Recovery and trigger dispatch must occur in the same managed turn start");
      });

      it("Envenomed stacks, and each stack deals 1 poison when its creature's turn starts", async function () {
        const enc = await encounter({name:"envenomed"});
        await begin(enc);
        await enc.actor.toggleCondition("envenomed",{levels:2});
        const effect = await enc.actor.toggleCondition("envenomed");
        assert.equal(effect.system.level,3,"A third application is a third stack");
        await advance(enc);
        assert.equal(liveToken(enc).actor.getResource("health").value,7,"Three stacks deal 3 at turn start");
      });

      it("2024: a dying character rolls its death save when its turn starts", async function () {
        const enc = await encounter({name:"death save"});
        await begin(enc);
        await enc.actor.update({"system.resources.health.value":0});
        await enc.actor.toggleCondition("unconscious");
        await advance(enc);
        const live = liveToken(enc).actor;
        const saves = live.system.deathSaves;
        assert.isTrue((saves.successes + saves.failures > 0) || (live.getResource("health").value === 1),
          `The death save counted (${JSON.stringify(saves)}, health ${live.getResource("health").value})`);
      });

      it("2024 Incapacitated: initiative at disadvantage, concentration ends, and Unconscious brings Prone", async function () {
        const enc = await encounter({name:"incapacitated caster"});
        // On a Token: a world Actor whose Tokens are unlinked is only their template, and sustains or bears nothing.
        const ally = (await fixtures.createToken(enc.scene,await fixtures.createActor({name:"blessed ally"}),{name:"blessed ally",x:300})).actor;
        const blessing = await fixtures.createEffect(ally,{name:"blessing"});
        await blessing.update({"flags.wildpath.conditionEffect.concentration.sourceRef":`token:${enc.token.id}`});
        await enc.actor.toggleCondition("stunned");
        assert.match(enc.combatant._getInitiativeFormula(),/^2d20kl/u,"Stunned rolls initiative at disadvantage");
        for (let i = 0; (i < 40) && ally.effects.get(blessing.id); i++) await new Promise(resolve => setTimeout(resolve,50));
        assert.notExists(ally.effects.get(blessing.id),"The caster's concentration ended with it");
        await enc.actor.toggleCondition("stunned",{levels:-1});
        await enc.actor.toggleCondition("unconscious");
        const has = id => liveToken(enc).actor.effects.some(effect => effect.system?.type === id);
        for (let i = 0; (i < 40) && !has("prone"); i++) await new Promise(resolve => setTimeout(resolve,50));
        assert.isTrue(has("prone"),"Unconscious includes Prone");
        await enc.actor.toggleCondition("unconscious",{levels:-1});
        assert.isTrue(has("prone"),"and the creature is still Prone when it wakes");
      });

      it("a transformation gives the creature's Token the form's size, and reverting gives its own back", async function () {
        const enc = await encounter({name:"shifter"});
        const bear = await fixtures.createActor({name:"large bear",type:"npc"});
        await bear.update({"prototypeToken.width":2,"prototypeToken.height":2});
        await enc.actor.transform(bear);
        const token = () => game.scenes.get(enc.scene.id).tokens.get(enc.token.id);
        assert.deepEqual([token().width,token().height],[2,2],"The form is Large");
        await enc.actor.revertTransformation();
        assert.deepEqual([token().width,token().height],[1,1],"Back to its own size");
      });

      it("a summoning Action places its creatures beside the caster as its summons, gone with its concentration", async function () {
        const enc = await encounter({name:"summoner"});
        const wolf = await fixtures.createActor({name:"summoned wolf",type:"npc"});
        const scene = game.scenes.get(enc.scene.id);
        const before = new Set(scene.tokens.map(token => token.id));
        const summoned = await game.wildpath.summons.afterResolution({options:{actor:enc.actor},state:{
          actionDefinition:{label:"Call Wolves",summon:{actorRef:wolf.uuid,count:2,concentration:true}},
          source:{tokenRef:enc.token.uuid}}});
        assert.lengthOf(summoned,2);
        const tokens = scene.tokens.filter(token => !before.has(token.id));
        assert.lengthOf(tokens,2,"Two wolves arrive");
        for (const token of tokens) {
          assert.isFalse(token.actorLink);
          assert.deepEqual(token.actor.system.companion.controllers,[enc.actor.uuid],"Each is the caster's summon");
          assert.equal(token.actor.system.companion.kind,"summon");
          const offset = scene.grid.getOffset({x:token.x,y:token.y}), caster = scene.grid.getOffset({x:enc.token.x,y:enc.token.y});
          assert.equal(Math.max(Math.abs(offset.i - caster.i),Math.abs(offset.j - caster.j)),1,"beside the caster");
        }
        const marker = enc.actor.effects.find(effect => effect.flags?.wildpath?.summonTokens);
        assert.exists(marker,"The caster concentrates on them");
        await marker.delete();
        for (let i = 0; (i < 40) && scene.tokens.some(token => !before.has(token.id)); i++) await new Promise(resolve => setTimeout(resolve,50));
        assert.isFalse(scene.tokens.some(token => !before.has(token.id)),"Ending the concentration dismisses them");
      });

      /** A feature whose automatic Trigger deals `amount` poison to its owner on `event` (optionally gated). */
      function stingFeature(actor, {event, amount, predicate=null}) {
        return fixtures.createItem(actor, {name:`sting on ${event}`, system:{ruleElements:[{id:"sting", type:"Trigger", data:{
          event, ...(predicate ? {predicate} : {}),
          action:{schemaVersion:1, id:`action:qa-sting-${amount}`, label:"QA Sting", costs:{allOf:[]},
            damage:[{id:"sting", expression:{type:"constant", value:amount}, damageType:"poison", provenance:"spell-base"}]}}}]}});
      }
      async function until(condition, message) {
        for (let waited = 0; waited < TURN_EVENT_TIMEOUT; waited += 50) {
          if (condition()) return;
          await new Promise(resolve => setTimeout(resolve, 50));
        }
        assert.fail(message);
      }

      it("an Item's automatic Trigger runs as an authority Action at turn start, and another when initiative is rolled", async function () {
        const enc = await encounter({name:"automatic triggers"});
        await begin(enc); // Round 1 starts before the features exist.
        await stingFeature(enc.actor, {event:"turn.started", amount:1});
        await stingFeature(enc.actor, {event:"initiative.rolled", amount:2});
        await advance(enc);
        assert.equal(liveToken(enc).actor.getResource("health").value, 9, "the turn-start sting lands once");
        await enc.combat.rollInitiative([enc.combatant.id]);
        await until(() => liveToken(enc).actor.getResource("health").value === 7, "the initiative sting must land");
        assert.equal(baseSource(enc).resources.health.value, 10, "the base world Actor is untouched");
      });

      it("an Emanation Trigger reaches the creatures around its creature: at its turn's end, and when another's turn starts there", async function () {
        const scene = await fixtures.createScene({name:"emanation"});
        const make = async (name, x) => {
          const actor = await fixtures.createActor({name, type:"npc"});
          return fixtures.createToken(scene, actor, {name, x, y:100});
        };
        const azer = await make("azer", 100);
        const near = await make("near", 200);
        const far = await make("far", 600);
        const burn = (event, amount, around) => ({schemaVersion:1, id:`burn-${amount}`, type:"Trigger", data:{kind:"automation", event, around,
          action:{schemaVersion:1, id:`action:qa-burn-${amount}`, label:"QA Burn", costs:{allOf:[]},
            damage:[{id:"burn", expression:{type:"constant", value:amount}, damageType:"fire", provenance:"spell-base"}]}}});
        const live = token => game.scenes.get(scene.id).tokens.get(token.id).actor;
        await live(azer).createEmbeddedDocuments("Item", [{name:"Fire Aura", type:"feature", system:{active:true, ruleElements:[
          burn("turn.ended", 2, {radius:5, affects:"others"}), burn("turn.started", 3, {radius:5, affects:"others", on:"others"})]}}]);
        const combat = await fixtures.createCombat(scene, [azer, near, far]);
        for ( const [token, initiative] of [[azer, 20], [near, 10], [far, 5]] ) {
          await combat.setInitiative(combat.combatants.find(entry => entry.tokenId === token.id).id, initiative);
        }
        const health = token => live(token).getResource("health").value;
        await transition(combat, () => combat.startCombat({askInitiative:false}));
        assert.equal(combat.combatant.tokenId, azer.id);
        // One turn change: the azer's turn ends (2 to the creature beside it), and that creature's own turn starts in the aura (3).
        await transition(combat, () => combat.nextTurn());
        assert.equal(combat.combatant.tokenId, near.id);
        await until(() => health(near) === 5, "2 as the azer's turn ends, and 3 as its own starts there");
        assert.deepEqual([health(azer), health(far)], [10, 10], "not its bearer, nor one 25 feet away");
        await transition(combat, () => combat.nextTurn());
        assert.equal(health(far), 10, "the far creature's turn starts outside it");
      });

      /** Three monsters in the order a, b, c with shared turns on, the fight begun; `run` gets it and the setting is put back after. */
      async function sharedTurns(run) {
        const saved = game.settings.get("wildpath","sharedTurns");
        await game.settings.set("wildpath","sharedTurns",true);
        try {
          const scene = await fixtures.createScene({name:"shared turns"});
          const tokens = {};
          for (const [index,name] of ["a","b","c"].entries()) {
            tokens[name] = await fixtures.createToken(scene,await fixtures.createActor({name,type:"npc"}),{name,x:100 + (index * 200),y:100});
            await tokens[name].update({disposition:CONST.TOKEN_DISPOSITIONS.HOSTILE});
          }
          const combat = await fixtures.createCombat(scene,Object.values(tokens));
          const member = name => combat.combatants.find(entry => entry.tokenId === tokens[name].id);
          for (const [name,initiative] of [["a",20],["b",15],["c",10]]) await combat.setInitiative(member(name).id,initiative);
          await transition(combat,() => combat.startCombat({askInitiative:false}));
          await run({combat,member,live:name => game.scenes.get(scene.id).tokens.get(tokens[name].id).actor,
            order:() => combat.turns.map(entry => ["a","b","c"].find(name => member(name) === entry)).join(" "),
            stored:() => [combat._source.turn,combat.turn,combat.round],
            begun:name => until(() => (member(name).flags.wildpath.turnStarted === combat.round) && !member(name).flags.wildpath.turnStartedOpen,`${name}'s start must run`)});
        } finally {
          await game.settings.set("wildpath","sharedTurns",saved);
        }
      }

      it("Combat#takeTurn: V14 leaves the turn at its place under the creature taking over, ends nothing of the one that waits, and starts it no second time", async function () {
        const {commitConditionEffectMutationPlan} = await import("../../resolvers/condition-effect-commit-resolver.mjs");
        await sharedTurns(async ({combat,member,live,order,stored,begun}) => {
          const effect = (name,expiry) => commitConditionEffectMutationPlan(live("a"),{type:"conditionEffect",conditionId:name,levels:1,action:"create",
            definition:{name,custom:true,duration:{value:1,units:"rounds",expiry}},duration:null,source:{actorId:live("a").id,tokenId:live("a").token.id,uuid:live("a").uuid},
            concentration:null,sourceRef:null,originRef:null,metadata:{}});
          const has = name => live("a").effects.some(entry => entry.flags?.wildpath?.conditionEffect?.conditionId === name);
          const settled = turnEventsSettled(combat); // the hook every client gets
          assert.isTrue(await combat.takeTurn(member("c").id));
          const {prior,current} = await settled;
          assert.deepEqual([prior.combatantId,current.combatantId],[member("a").id,member("c").id]);
          assert.equal(order(),"c a b");
          assert.deepEqual(stored(),[0,0,1],"the place of the turn, stored and shown, is unchanged");
          assert.strictEqual(combat.combatant,member("c"));
          await begun("c");
          assert.equal(member("a").flags.wildpath.turnHeld,1);
          assert.notEqual(member("a").flags.wildpath.turnEnded,1,"no turn end for the one that waits");
          // Given while it waits: one to the start of its next turn, one to the end of its turn.
          assert.isTrue((await effect("qa-next-start","targetTurnStart")).ok);
          assert.isTrue((await effect("qa-own-end","targetTurnEnd")).ok);
          await live("a").update({"system.resources.reaction.spent":1});
          await transition(combat,() => combat.nextTurn());
          assert.strictEqual(combat.combatant,member("a"));
          assert.equal(member("c").flags.wildpath.turnEnded,1,"Foundry ended the turn of the one that took over");
          assert.equal(live("a").getResource("reaction").spent,1,"the Reaction spent meanwhile is not given back");
          assert.deepEqual([has("qa-next-start"),has("qa-own-end")],[true,true],"going on is no turn start");
          await transition(combat,() => combat.nextTurn());
          assert.strictEqual(combat.combatant,member("b"));
          assert.deepEqual([has("qa-next-start"),has("qa-own-end")],[true,false],"its turn end");
          await transition(combat,() => combat.nextTurn());
          await transition(combat,() => combat.nextTurn());
          assert.deepEqual([combat.round,combat.combatant.id],[2,member("a").id],"the order chosen lasts");
          assert.isFalse(has("qa-next-start"),"its next turn start");
          assert.equal(live("a").getResource("reaction").spent,0);
        });
      });

      it("Combat#goNext changes the order and no turn; a creature that has moved is not taken over from", async function () {
        await sharedTurns(async ({combat,member,live,order,stored}) => {
          let turns = 0;
          const id = Hooks.on("combatTurnChange",changed => { if (changed.id === combat.id) turns += 1; });
          try {
            assert.isTrue(await combat.goNext(member("c").id));
            assert.equal(order(),"a c b");
            await live("a").update({"system.resources.movement.spent":5});
            assert.isFalse(await combat.takeTurn(member("c").id));
            assert.deepEqual([order(),...stored(),turns],["a c b",0,0,1,0]);
            assert.deepEqual(["a","b","c"].map(name => member(name).initiative),[20,15,10],"nobody's initiative changes");
          } finally {
            Hooks.off("combatTurnChange",id);
          }
        });
      });

      it("a death Trigger reaches the creatures around its creature as it dies (Death Burst)", async function () {
        const scene = await fixtures.createScene({name:"death burst"});
        const make = async (name, x) => fixtures.createToken(scene, await fixtures.createActor({name, type:"npc"}), {name, x, y:100});
        const mephit = await make("mephit", 100);
        const near = await make("beside it", 200);
        const live = token => game.scenes.get(scene.id).tokens.get(token.id).actor;
        await live(mephit).createEmbeddedDocuments("Item", [{name:"Death Burst", type:"feature", system:{active:true, ruleElements:[
          {schemaVersion:1, id:"burst", type:"Trigger", data:{kind:"automation", event:"creature.died", around:{radius:5, affects:"others"},
            action:{schemaVersion:1, id:"action:qa-burst", label:"QA Burst", costs:{allOf:[]},
              damage:[{id:"burst", expression:{type:"constant", value:3}, damageType:"fire", provenance:"spell-base"}]}}}]}}]);
        await live(mephit).update({"system.resources.health.value":0});
        await game.wildpath.dying.afterPlans(live(mephit), [{type:"damage", from:4, to:0, max:10, amount:6}]);
        await until(() => live(near).getResource("health").value === 7, "the creature beside it takes 3");
        assert.isTrue(live(mephit).effects.some(effect => effect.system?.type === "dead"), "an NPC at 0 dies");
      });

      it("Actor#rest runs a rest Trigger whose predicate names the rest it answers", async function () {
        const enc = await encounter({name:"rest trigger"});
        await stingFeature(enc.actor, {event:"rest.completed", amount:3,
          predicate:{equals:{path:"event.data.restType", value:"longRest"}}});
        await enc.actor.rest("shortRest");
        assert.equal(liveToken(enc).actor.getResource("health").value, 10, "a short rest does not answer it");
        await enc.actor.rest("longRest");
        assert.equal(liveToken(enc).actor.getResource("health").value, 7, "the long rest does, before rest() returns on the GM");
      });

      it("Actor#startTurn rejects a stale turn context and a non-incoming Actor without mutating resources", async function () {
        const enc = await encounter({name:"guard",baseSystem:{resources:{action:{value:0}}}});
        await begin(enc);
        await enc.actor.update({"system.resources.action.value":0,"system.resources.movement.value":5});
        const live0 = liveToken(enc);
        const syntheticBefore = live0.actor.toObject(true).system.resources;
        const deltaBefore = deltaSource(live0);
        const baseBefore = baseSource(enc).resources;
        const {combat, combatant} = enc;
        const context = {round:combat.round,turn:combat.turn,skipped:false};
        const events = getCombatTurnStartLifecycleEvents(combat, combatant, context);

        const stale = await enc.actor.startTurn({combat,combatant,context:{...context,turn:context.turn+1},events});
        assert.equal(stale.ok,false,"A turn context that does not match the committed Combat must be rejected");
        assert.equal(stale.code,TURN_RECOVERY_CODES.INVALID_LIFECYCLE,"Stale context must report the production lifecycle code");

        const wrong = await enc.base.startTurn({combat,combatant,context,events});
        assert.equal(wrong.ok,false,"The base world Actor is not the incoming synthetic Combatant Actor");
        assert.equal(wrong.code,TURN_RECOVERY_CODES.ACTOR_NOT_INCOMING_COMBATANT,"Wrong Actor must report the production mismatch code");

        const live = liveToken(enc);
        assert.deepEqual(live.actor.toObject(true).system.resources,syntheticBefore,"Rejected recovery must not mutate synthetic source");
        assert.deepEqual(deltaSource(live),deltaBefore,"Rejected recovery must not write to the ActorDelta");
        assert.deepEqual(baseSource(enc).resources,baseBefore,"Rejected recovery must not mutate the base world Actor");
        assert.equal(live.actor.getResource("action").value,0,"Prepared action must remain degraded after rejection");
      });
    });
  }, {displayName:"WILDPATH: Real Foundry Combat",preSelected:false});
}
