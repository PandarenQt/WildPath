import {test} from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {assertReads} from "./fixtures/converter-reads.mjs";
import "./fixtures/foundry-actor-globals.mjs";

// Magic ammunition (gap cluster fw-ammo): the piece a shot fires is its equipped gear first, the shot carries it as a
// weapon of its own (`weapon:<id>`, its bindings' `enchanted:<key>`), its binding's hit rider is a Trigger of the binding on
// `weapon:{{host}}` (never an Action to use by hand), a binding lost on a hit ends with the stack's first hit, and the
// enchant Action uses its piece up.
const {default: WildPathActor} = await import("../module/documents/actor.mjs");
const {actionCombatStatistics} = await import("../module/helpers/combat-statistics.mjs");
const {ammunitionOf, firedAmmunition, idleMagicAmmunition, recoverable, spendAmmunition} = await import("../module/adapters/foundry-v14-ammunition.mjs");
const {hostedRules} = await import("../module/helpers/effect-sources.mjs");
const {createFoundryReactionProvider} = await import("../module/adapters/foundry-v14-reaction-provider.mjs");
const {validateActionDefinition} = await import("../module/helpers/action-definitions.mjs");
const {createFoundryEnchantments} = await import("../module/adapters/foundry-v14-enchantments.mjs");
const {convertItem, pieceLostOnHit} = await import("../scripts/content/dnd5e-to-wildpath.mjs");

const binding = (key, extra={}, rules=[]) => ({id: `bind-${key}`, flags: {wildpath: {enchantment: {key, ...extra}}}, disabled: false,
  isSuppressed: false, system: {ruleElements: rules}});
const arrows = (id, quantity, {active=false, effects=[]}={}) => {
  const item = {id, uuid: `Actor.archer.Item.${id}`, type: "gear", name: id, flags: {wildpath: {source: {subtype: "arrow"}}},
    system: {quantity, active, modifiers: []}, effects,
    update: async changes => { item.system.quantity = changes["system.quantity"]; },
    deleteEmbeddedDocuments: async (type, ids) => { item.effects = item.effects.filter(effect => !ids.includes(effect.id)); }};
  return item;
};
const archer = (items, type="character") => {
  const all = Object.assign([...items], {get: id => all.find(item => item.id === id)});
  const actor = Object.assign(Object.create(WildPathActor.prototype), {id: "archer", uuid: "Actor.archer", type, effects: [],
    statuses: new Set(), flags: {}, system: {}, allApplicableEffects: () => [], items: all,
    setFlag: async (scope, key, value) => { actor.flags.wildpath = {...(actor.flags.wildpath ?? {}), [key]: value}; },
    unsetFlag: async (scope, key) => { delete actor.flags.wildpath[key]; }});
  return actor;
};
const bow = {ammunition: "arrow", attack: {type: "ranged", statistic: "weapon", weapon: {category: "martial", melee: false}},
  damage: [{id: "arrow", expression: {type: "dice", number: 1, faces: 8}, damageType: "piercing", provenance: "weapon-base"}]};

test("the piece a shot fires is its character's equipped piece of that kind first, else the first; a stat block fires none", () => {
  const plain = arrows("plain", 20);
  const magic = arrows("magic", 5, {active: true});
  const actor = archer([plain, magic]);
  assert.deepEqual(ammunitionOf(actor, "arrow").map(item => item.id), ["magic", "plain"]);
  assert.equal(firedAmmunition(actor, bow), magic);
  assert.equal(firedAmmunition(archer([plain, arrows("magic", 5)]), bow), plain, "nothing equipped: its first");
  assert.equal(firedAmmunition(archer([plain, arrows("magic", 0, {active: true})]), bow), plain, "an empty equipped stack is passed over");
  assert.equal(firedAmmunition(archer([plain], "npc"), bow), null);
  assert.equal(firedAmmunition(actor, {...bow, attack: undefined}), null, "no attack");
});

test("a weapon that makes its own ammunition (ammunition -2 or lower) fires no piece, so a magic piece's rules stay out", () => {
  const own = {schemaVersion: 1, id: "own-arrows", type: "Modifier", predicate: {tagsAll: ["weapon:energy"]}, data: {domains: ["ammunition"], value: -2}};
  const feature = {id: "feat", uuid: "Actor.archer.Item.feat", type: "feature", system: {active: true, modifiers: [], ruleElements: [own]}};
  const fired = id => actionCombatStatistics(archer([feature, arrows("magic", 5, {active: true})]), bow, {item: {id, flags: {}}}).attack.ammunitionId ?? null;
  assert.deepEqual([fired("energy"), fired("longbow")], [null, "magic"]);
});

test("Energy Bow: a template on its wielder's bow, Force and arrows of its own; Restraint gives up a hit's damage, Transport teleports the willing", async () => {
  const {srdItem} = await import("./fixtures/packed.mjs");
  const bowItem = srdItem("energy-bow-863b1z18q5rbr000").system.definition;
  const rules = bowItem.enchant.effects[0].ruleElements;
  assert.deepEqual(rules.filter(rule => rule.type !== "Trigger").map(rule => [rule.data.domains[0], rule.data.damageTypes ?? rule.data.value]),
    [["attack", 1], ["damage", 1], ["damage.weapon", ["force"]], ["ammunition", -2]]);
  const {data} = rules.find(rule => rule.type === "Trigger");
  assert.deepEqual([data.event, data.policy, data.action.rider, data.action.save], ["attack.hit", "ask", {forgoDamage: true}, {ability: "might", dc: {value: 15}}]);
  const {push, targeting} = srdItem("energy-bow-arrow-of-transport-").system.definition;
  assert.deepEqual([push, targeting.maxSize, targeting.notHostile], [{distance: 10, choose: "space", thrown: true, teleport: true, seen: true}, "medium", true]);
  assert.equal(validateActionDefinition(bowItem).ok, true);
});

test("a shot carries its piece as a weapon of its own, with the piece's working bindings, so a rule on that piece counts", () => {
  // A rule reading the piece's tag (as a binding's own `weapon:{{host}}` reads, hosted) and one reading its binding's key.
  const onPiece = {schemaVersion: 1, id: "on-piece", type: "ExtraDamage", predicate: {tagsAll: ["weapon:magic"]},
    data: {domains: ["damage.weapon"], expression: {type: "constant", value: 1}, damageType: "force"}};
  const feature = {id: "feat", uuid: "Actor.archer.Item.feat", type: "feature", system: {active: true, modifiers: [], ruleElements: [onPiece]}};
  const read = (items, type) => {
    const statistics = actionCombatStatistics(archer([feature, ...items], type), bow, {item: {id: "longbow", flags: {}}});
    return [statistics.attack.ammunitionId ?? null, statistics.attack.enchantments ?? [],
      (statistics.damage?.extraComponents ?? []).map(entry => entry.metadata.ruleId)];
  };
  assert.deepEqual(read([arrows("plain", 20), arrows("magic", 5, {active: true, effects: [binding("slaying")]})]),
    ["magic", ["slaying"], ["on-piece"]]);
  assert.deepEqual(read([arrows("plain", 20), arrows("magic", 5, {effects: [binding("slaying")]})]), ["plain", [], []],
    "the magic piece unequipped: the plain one fires");
  assert.deepEqual(read([arrows("magic", 5, {active: true, effects: [{...binding("slaying"), isSuppressed: true}]})]),
    ["magic", [], ["on-piece"]], "a suppressed binding gives no key; the piece is still the one fired");
  assert.deepEqual(read([arrows("magic", 5, {active: true})], "npc"), [null, [], []], "a stat block fires and spends none");
});

test("a hit from a stack ends its bindings lost on a hit; a miss, another binding or a suppressed one stays; recovery counts it", async () => {
  const game = {combat: {started: true, combatants: []}};
  const shoot = async (effects, hits) => {
    const piece = arrows("magic", 3, {active: true, effects});
    const actor = archer([piece]);
    game.combat.combatants = [{actor}];
    await spendAmmunition({options: {actor}, state: {actionDefinition: bow, results: {attackResolution: {hits}}}}, {game});
    return [piece.system.quantity, piece.effects.map(effect => effect.id), recoverable([actor]).map(entry => entry.spent)];
  };
  assert.deepEqual(await shoot([binding("plus-one", {lostOnHit: true}), binding("glow")], [{outcome: "hit"}]), [2, ["bind-glow"], [1]],
    "it hit: no longer magical, and counted for recovery as a mundane piece");
  assert.deepEqual(await shoot([binding("plus-one", {lostOnHit: true})], []), [2, ["bind-plus-one"], [1]], "a miss keeps its magic");
  assert.deepEqual(await shoot([binding("plus-one")], [{outcome: "hit"}]), [2, ["bind-plus-one"], [1]], "a binding not lost on a hit");
  assert.deepEqual(await shoot([{...binding("plus-one", {lostOnHit: true}), isSuppressed: true}], [{outcome: "hit"}]),
    [2, ["bind-plus-one"], [1]], "a suppressed binding made nothing magical");
});

test("the reaction provider offers a working binding's hit rider as its Item's, on that Item's shots alone", () => {
  const rider = {schemaVersion: 1, id: "rider", type: "Trigger", data: {kind: "reaction", event: "attack.hit", policy: "always",
    match: {phase: "interrupt", sourceTokenId: "{self}", tagsAll: ["weapon:{{host}}"]},
    action: {schemaVersion: 1, id: "action:rider", label: "Rider", costs: {allOf: []}, range: {type: "special"},
      targeting: {type: "single", required: true, count: 1}, save: {ability: "fortitude", dc: {value: 17}}}}};
  const triggers = effects => {
    const quiver = {...arrows("quiver", 20, {active: true, effects: effects.map(effect => ({...effect, parent: {documentName: "Item", id: "quiver"}}))})};
    const shooter = {id: "archer", uuid: "Scene.s.Token.archer", disposition: 1, actor: {id: "a", uuid: "Actor.a", items: [quiver], statuses: new Set()}};
    const target = {id: "orc", uuid: "Scene.s.Token.orc", disposition: -1, actor: {id: "o", uuid: "Actor.o", items: [], statuses: new Set()}};
    const scene = {grid: {distance: 5}, tokens: [shooter, target]};
    return (createFoundryReactionProvider({resolve: () => null})({scene, token: shooter}).reactions?.triggers ?? [])
      .filter(trigger => trigger.event?.type === "attack.hit");
  };
  const [offered, ...more] = triggers([binding("slaying", {}, [rider])]);
  assert.equal(more.length, 0);
  assert.deepEqual([offered.event.type, offered.event.sourceTokenId, offered.event.tagsAll], ["attack.hit", "archer", ["weapon:quiver"]]);
  assert.equal(offered.reaction.action.id, "action:rider");
  assert.equal(offered.metadata.reactionPolicy, "always");
  assert.deepEqual(triggers([{...binding("slaying", {}, [rider]), disabled: true}]), [], "a disabled binding gives none");
  assert.deepEqual(triggers([{...binding("slaying", {}, [rider]), isSuppressed: true}]), [], "nor a suppressed one");
  assert.deepEqual(triggers([{id: "glow", flags: {}, system: {ruleElements: [rider]}}]), [], "nor an effect that is no binding");
});

test("an enchantment effect's lostOnHit is true or absent, and the adapter keeps it on its binding", async () => {
  const definition = effect => ({schemaVersion: 1, id: "action:bind", label: "Bind", costs: {allOf: []}, targeting: {type: "self"},
    configuration: [{id: "item", type: "select-one", label: "Item", required: true, options: [], optionsFrom: {type: "gear", kinds: []}}],
    enchant: {choiceId: "item", key: "bind", effects: [{name: "Bind", ruleElements: [], ...effect}]}});
  const paths = effect => validateActionDefinition(definition(effect)).errors.map(entry => entry.path);
  assert.deepEqual(paths({lostOnHit: true}), []);
  assert.deepEqual(paths({lostOnHit: "yes"}), ["enchant.effects.0.lostOnHit"]);
  const created = [];
  const quiver = {id: "quiver", effects: [], createEmbeddedDocuments: async (type, data) => { created.push(...data); return data; }};
  const actor = {uuid: "Actor.a", system: {details: {level: 1}}, items: {get: id => (id === "quiver" ? quiver : null)}};
  const game = {user: {id: "gm"}, users: {activeGM: {id: "gm"}}, actors: [], scenes: []};
  const state = {actionDefinition: definition({lostOnHit: true}), configuration: {choices: [{id: "item", value: "quiver"}]}};
  await createFoundryEnchantments({game}).afterResolution({options: {actor}, state});
  assert.equal(created[0].flags.wildpath.enchantment.lostOnHit, true);
});

test("pieceLostOnHit: a magic piece of ammunition whose text says it loses its magic once it hits", () => {
  const read = text => pieceLostOnHit({type: "consumable", system: {type: {value: "ammo"}, description: {value: text}}});
  assertReads(read, {reads: [
    {name: "no longer magical", text: "<p>Once this piece strikes a target, it is no longer magical.</p>", expected: true},
    {name: "becomes nonmagical", text: "<p>After its burst, the piece becomes nonmagical.</p>", expected: true}
  ], misses: [
    {name: "nothing said", text: "<p>This piece glows faintly.</p>"},
    {name: "magical still", text: "<p>The piece is still magical after it hits.</p>"}
  ]});
  assert.equal(pieceLostOnHit({type: "weapon", system: {description: {value: "<p>It is no longer magical.</p>"}}}), null, "not ammunition");
});

// A synthetic magic piece in dnd5e 6.x's shape (mechanics only, wording our own): an enchant activity that brings a passive
// save along on each binding.
const SRD = {license: "CC-BY-4.0", rules: "2024", book: ""};
const piece = (name, text, bindings, save) => convertItem({_id: `test${name.replace(/\W/g, "")}`.padEnd(16, "0").slice(0, 16),
  name, type: "consumable", img: "icons/svg/arrow.svg", effects: [...bindings.map(([_id, effectName]) => ({_id, name: effectName, type: "enchantment",
    changes: [], transfer: true})),
  {_id: "effprone00000000", name: "Prone", statuses: ["prone"], changes: [], transfer: false}],
  system: {source: SRD, identifier: name.toLowerCase().replace(/\W+/g, "-"), type: {value: "ammo", subtype: ""}, description: {value: text},
    activities: {
      e: {_id: "actenchant000000", type: "enchant", name, sort: 0, activation: {type: "action", condition: ""}, consumption: {targets: []},
        range: {units: "self"}, target: {affects: {}, template: {}}, duration: {units: "inst"}, restrictions: {type: ""},
        effects: bindings.map(([_id]) => ({_id, riders: {activity: ["actsave000000000"], effect: [], item: []}}))},
      s: {_id: "actsave000000000", type: "save", name: "Toppling Save", sort: 0, activation: {type: "", condition: "when hit by this ammunition"},
        consumption: {targets: []}, range: {units: "any"}, target: {affects: {count: "1", type: "creature"}, template: {}}, duration: {units: "inst"},
        save: {ability: "str", dc: {calculation: "", formula: "12"}}, damage: {parts: []}, effects: [{_id: "effprone00000000"}], ...save}}}});

// A binding's rider rule as the stack it lands on reads it (hostedRules).
const hosted = (effect, id="quiver") => hostedRules({parent: {documentName: "Item", id}, system: {ruleElements: effect.ruleElements}});
const riderOf = effect => hosted(effect).find(rule => rule.type === "Trigger");

test("a magic piece's passive save is its binding's hit rider rule, by creature type when its name ends in one; binding uses the piece up", () => {
  const text = "<p>A creature this piece strikes makes a DC 12 Strength saving throw or falls Prone. Once it strikes, it is no longer magical.</p>";
  const result = piece("Toppling Shot", text, [["effbind000000000", "Toppling Shot"]]);
  assert.deepEqual(result.items.map(item => item.name), ["Toppling Shot"], "no Action of its own for the save");
  assert.deepEqual(result.notes, []);
  const {definition} = result.items[0].system;
  assert.deepEqual(validateActionDefinition(definition).errors, []);
  assert.deepEqual(definition.effects, [{id: "destroyed", type: "item", item: "granting", outcome: "destroy", appliesTo: "source", withPool: true}],
    "binding uses the piece up, so it binds once");
  const [effect] = definition.enchant.effects;
  assert.equal(effect.lostOnHit, true);
  assert.equal("grantedActions" in effect, false, "no Action to use by hand");
  const {data} = riderOf(effect);
  assert.equal(data.action.label, "Toppling Shot (Toppling Save)");
  assert.deepEqual([data.action.costs, data.action.save, data.policy], [{allOf: []}, {ability: "might", dc: {value: 12}}, "always"]);
  assert.equal(data.action.effects[0].conditionId, "prone");
  assert.deepEqual([data.kind, data.event, data.match, data.triggerPredicate],
    ["reaction", "attack.hit", {phase: "interrupt", sourceTokenId: "{self}", tagsAll: ["weapon:quiver"]}, undefined],
    "on the stack it is bound to; no type named: any creature hit");

  const typed = piece("Bane Shot", "<p>Made against one kind of creature.</p>", [["effbindbeast0000", "Bane Shot Beasts"], ["effbindfey000000", "Bane Shot Fey"]]);
  const effects = typed.items[0].system.definition.enchant.effects;
  assert.deepEqual(effects.map(entry => riderOf(entry).data.triggerPredicate),
    [{equals: {path: "targetType", value: "beast"}}, {equals: {path: "targetType", value: "fey"}}]);
  assert.equal("lostOnHit" in effects[0], false, "its text keeps its magic");
  assert.deepEqual(typed.notes, [], "nothing lost, so nothing to note");
  assert.deepEqual(typed.items[0].system.definition.configuration.at(-1).options.map(option => option.label), ["Bane Shot Beasts", "Bane Shot Fey"]);
  // Typed and lost on a hit: a hit on another type ends it too, which is noted.
  const lost = piece("Bane Shot", "<p>Made against one kind of creature. After it strikes, it becomes nonmagical.</p>",
    [["effbindbeast0000", "Bane Shot Beasts"], ["effbindfey000000", "Bane Shot Fey"]]);
  assert.equal(lost.notes.length, 1);
  assert.match(lost.notes[0], /does not name also ends its magic/u);
});

test("only a stack of magic ammunition not equipped says that its magic waits for that, and not one yet to be identified", () => {
  const magic = {effects: [binding("plus-1")]};
  const told = (item, options) => idleMagicAmmunition(item, options);
  assert.equal(told(arrows("magic", 5, magic)), true);
  const own = arrows("own", 5);
  own.system.ruleElements = [{type: "Modifier"}];
  assert.equal(told(own), true, "rules of its own");
  assert.deepEqual([told(arrows("plain", 5)), told(arrows("ready", 5, {...magic, active: true}))], [false, false]);
  const sword = arrows("ring", 1, magic);
  sword.flags.wildpath.source.subtype = "ring";
  assert.equal(told(sword), false);
  const unknown = Object.assign(arrows("odd", 5, magic), {_source: {system: {identified: false, unidentified: {name: "Odd arrows"}}}});
  assert.deepEqual([told(unknown), told(unknown, {isGM: true})], [false, true]);
});

test("a save with an activation of its own is not a piece's rider", () => {
  const text = "<p>A creature this piece strikes makes a DC 12 Strength saving throw or falls Prone.</p>";
  const own = piece("Toppling Shot", text, [["effbind000000000", "Toppling Shot"]], {activation: {type: "bonus", condition: ""}});
  assert.equal(own.items.some(item => item.system?.definition?.enchant?.effects?.some(entry => entry.ruleElements.some(rule => rule.type === "Trigger"))), false);
  assert.ok(own.items.some(item => item.name === "Toppling Shot (Toppling Save)"), "its own Action, as before");
});

test("SRD Ammunition of Slaying: one binding per creature type, each giving the DC 17 save on that type's hit, lost after", () => {
  const slaying = JSON.parse(fs.readFileSync("packs/_source/srd-items/ammunition-of-slaying-i1oi9eumu5tq0000.json", "utf8"));
  const {definition} = slaying.system;
  assert.deepEqual(validateActionDefinition(definition).errors, []);
  assert.equal(definition.effects.at(-1).outcome, "destroy", "used up as it binds");
  assert.equal(slaying.flags.wildpath.conversion.notes.length, 1, "a hit on another type ending it is noted");
  const dragons = definition.enchant.effects.find(entry => entry.name === "Ammunition of Slaying Dragons");
  assert.equal(dragons.lostOnHit, true);
  const {data} = riderOf(dragons);
  assert.deepEqual(validateActionDefinition(data.action).errors, []);
  assert.deepEqual(data.triggerPredicate, {equals: {path: "targetType", value: "dragon"}});
  assert.deepEqual(data.match.tagsAll, ["weapon:quiver"]);
  assert.deepEqual(data.action.save, {ability: "fortitude", dc: {value: 17}});
  assert.deepEqual(data.action.damage.map(part => [part.damageType, part.saveOutcomePolicy.success]), [["force", "half"]]);
  const plus = JSON.parse(fs.readFileSync("packs/_source/srd-items/ammunition-1-2-or-3-dmgAmmunition12o.json", "utf8"));
  assert.ok(plus.system.definition.enchant.effects.every(entry => entry.lostOnHit === true), "Ammunition +1, +2, +3: no longer magical once it hits");
  assert.equal(plus.system.definition.effects.at(-1).outcome, "destroy");
});
