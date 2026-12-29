import {test} from "node:test";
import assert from "node:assert/strict";

// Only the globals needed to import the real sheet and Actor classes; no Foundry application emulation.
const dropped = [];
class SheetBase { async _onDropItem(event, item) { dropped.push(item.type); return item.created ?? null; } }
globalThis.Actor = class {};
globalThis.foundry = {
  applications: {api: {HandlebarsApplicationMixin: Base => class extends Base {}, ApplicationV2: class {}, DialogV2: class {}},
    sheets: {ActorSheetV2: SheetBase, ItemSheetV2: class {}}},
  data: {fields: {}, ActiveEffectTypeDataModel: class {}},
  utils: {isEmpty: value => Object.keys(value).length === 0, escapeHTML: String}
};
const warned = [];
globalThis.game = {user: {isGM: false}, combats: [], i18n: {localize: key => key, format: (key, data) => `${key}:${data.name}:${data.by}`}};
foundry.applications.api.DialogV2.confirm = async () => true;
globalThis.ui = {notifications: {warn: message => void warned.push(message)}};
const {default: WildPathActor} = await import("../module/documents/actor.mjs");
const {default: WildPathActorSheet} = await import("../module/applications/actor-sheet.mjs");

/** A sheet on a creature whose one effect carries `rule`; what it is asked to look up or spend is recorded. */
function sheetOf(rule) {
  const asked = [];
  const effects = rule ? [{name: "Simulacrum", disabled: false, isSuppressed: false, system: {ruleElements: [rule]}}] : [];
  const actor = Object.assign(Object.create(WildPathActor.prototype), {id: "copy", uuid: "Actor.copy", name: "Ana", effects,
    statuses: new Set(), flags: {}, items: Object.assign([], {get: id => void asked.push(`item:${id}`)}),
    system: {abilities: {might: {value: 15}}, resources: {health: {value: 10, max: 10}}},
    recordsSettled: async () => {}, spendHitDice: async () => void asked.push("hit dice"), rest: async kind => void asked.push(`rest:${kind}`)});
  actor.allApplicableEffects = () => effects;
  const sheet = Object.assign(Object.create(WildPathActorSheet.prototype), {actor});
  Object.defineProperty(sheet, "isEditable", {value: true});
  return {sheet, asked};
}
const forbid = actions => ({schemaVersion: 1, id: "copy-bars", type: "Forbid", data: {actions}});
const {actions} = WildPathActorSheet.DEFAULT_OPTIONS;

test("the sheet's level-up button and a class drop are refused by a level-up Forbid; a background drop is not", async () => {
  warned.length = dropped.length = 0;
  const {sheet, asked} = sheetOf(forbid({tagsAny: ["level-up"]}));
  await actions.levelUp.call(sheet, {}, {dataset: {itemId: "wizard"}});
  assert.deepEqual(asked, [], "the class is never looked up");
  assert.equal(await sheet._onDropItem({}, {type: "class", parent: null}), null);
  assert.deepEqual(dropped, [], "no class Item is created");
  assert.deepEqual(warned, ["WILDPATH.REFUSAL.Forbidden:Ana:Simulacrum", "WILDPATH.REFUSAL.Forbidden:Ana:Simulacrum"]);
  await sheet._onDropItem({}, {type: "background", parent: null});
  await sheet._onDropItem({}, {type: "class", parent: {uuid: "Actor.copy"}});
  assert.deepEqual(dropped, ["background", "class"], "a background's choices stay open, and a class already its own only moves");
  const free = sheetOf(null);
  await actions.levelUp.call(free.sheet, {}, {dataset: {itemId: "wizard"}});
  assert.deepEqual(free.asked, ["item:wizard"], "without the Forbid its class levels up");
});

test("the sheet's rest button refused by a Forbid spends no Hit Dice and does not rest", async () => {
  warned.length = 0;
  const {sheet, asked} = sheetOf(forbid({tagsAny: ["rest"]}));
  await actions.rest.call(sheet, {}, {dataset: {recovery: "shortRest"}});
  await actions.rest.call(sheet, {}, {dataset: {recovery: "longRest"}});
  assert.deepEqual(asked, []);
  assert.equal(warned.length, 2);
  const free = sheetOf(forbid({tagsAny: ["rest:shortRest"]}));
  await actions.rest.call(free.sheet, {}, {dataset: {recovery: "longRest"}});
  assert.deepEqual(free.asked, ["rest:longRest"], "a Short Rest's Forbid leaves a Long Rest");
});

test("a Long Rest asks first and is told in the chat; a player can't rest during a fight, the GM can", async () => {
  const kept = {game: globalThis.game, confirm: foundry.applications.api.DialogV2.confirm};
  const posted = [];
  let yes = true;
  globalThis.ChatMessage = {create: async data => void posted.push(data), getSpeaker: ({actor}) => ({alias: actor.name}), getWhisperRecipients: () => [{id: "gm"}]};
  foundry.applications.api.DialogV2.confirm = async () => yes;
  try {
    const rest = async (recovery, {isGM=false, fight=false, owned=true, result=true}={}) => {
      warned.length = posted.length = 0;
      const {sheet, asked} = sheetOf(null);
      sheet.actor.hasPlayerOwner = owned;
      if ( !result ) sheet.actor.rest = async () => false;
      const combat = {started: true, combatants: [{actorId: "copy", actor: sheet.actor}]};
      globalThis.game = {user: {isGM}, combats: fight ? [combat] : [],
        i18n: {localize: key => key, format: (key, data) => `${key}:${data.names ?? data.name}`}};
      await actions.rest.call(sheet, {}, {dataset: {recovery}});
      return [asked, posted.map(({content, whisper}) => [content, ...whisper]), [...warned]];
    };
    const told = ["WILDPATH.REST.PartyRested:Ana"];
    assert.deepEqual(await rest("longRest"), [["rest:longRest"], [told], []]);
    assert.deepEqual(posted[0].speaker, {alias: "Ana"}, "the one who rested says it, not its player's own character");
    const walked = sheetOf(null);
    Object.assign(walked.sheet.actor, {flags: {wildpath: {travelled: {hours: 8, at: 0}}}, unsetFlag: async (_scope, key) => void walked.asked.push(`unset:${key}`)});
    for ( const recovery of ["shortRest", "longRest"] ) await actions.rest.call(walked.sheet, {}, {dataset: {recovery}});
    assert.deepEqual(walked.asked, ["hit dice", "rest:shortRest", "rest:longRest", "unset:travelled"], "a Long Rest ends its day of travel");
    for ( const recovery of ["shortRest", "longRest"] ) {
      assert.deepEqual(await rest(recovery, {fight: true}), [[], [], ["WILDPATH.REST.InCombat:Ana"]]);
    }
    assert.deepEqual(await rest("longRest", {fight: true, isGM: true}), [["rest:longRest"], [told], []]);
    assert.deepEqual((await rest("longRest", {isGM: true, owned: false}))[1], [[...told, "gm"]], "a monster's rest is told to GMs only");
    assert.deepEqual((await rest("longRest", {result: false}))[1], [], "a barred rest is not told");
    yes = false;
    assert.deepEqual(await rest("longRest"), [[], [], []], "declined");
  } finally {
    globalThis.game = kept.game;
    foundry.applications.api.DialogV2.confirm = kept.confirm;
    delete globalThis.ChatMessage;
  }
});

test("a fight that begins while a rest's window is open refuses the player, not the GM", async () => {
  const {DialogV2} = foundry.applications.api;
  const kept = {game: globalThis.game, confirm: DialogV2.confirm, input: DialogV2.input};
  globalThis.ChatMessage = {getSpeaker: () => ({}), create: async () => {}, getWhisperRecipients: () => []};
  const answers = {};
  DialogV2.confirm = async () => answers.confirm();
  DialogV2.input = async () => answers.input();
  try {
    const rest = async (recovery, isGM) => {
      warned.length = 0;
      const {sheet, asked} = sheetOf(null);
      sheet.actor.system.pools = [{id: "hit-die.d10", value: 3, max: 3}];
      globalThis.game = {user: {isGM}, combats: [], settings: {get: () => "2024"},
        i18n: {localize: key => key, format: (key, data) => `${key}:${data.names ?? data.name}`}};
      const ambush = answer => () => {
        asked.push("window");
        game.combats.push({started: true, combatants: [{actorId: "copy", actor: sheet.actor}]});
        return answer;
      };
      Object.assign(answers, {confirm: ambush(true), input: ambush({10: "1"})});
      await actions.rest.call(sheet, {}, {dataset: {recovery}});
      return [asked, [...warned]];
    };
    for ( const recovery of ["shortRest", "longRest"] ) {
      assert.deepEqual(await rest(recovery, false), [["window"], ["WILDPATH.REST.InCombat:Ana"]], recovery);
    }
    assert.deepEqual(await rest("shortRest", true), [["window", "hit dice", "rest:shortRest"], []]);
    assert.deepEqual(await rest("longRest", true), [["window", "rest:longRest"], []]);
  } finally {
    globalThis.game = kept.game;
    Object.assign(DialogV2, {confirm: kept.confirm, input: kept.input});
    delete globalThis.ChatMessage;
  }
});

test("Hit Dice spent after a Party Short Rest are not a second rest; at 0 Hit Points a rest asks for none and gives nothing", async () => {
  const kept = {game: globalThis.game, dialog: foundry.applications.api.DialogV2.input};
  const labels = [], reports = [], hours = [];
  let rulesVersion = "2024";
  globalThis.ChatMessage = {getSpeaker: () => ({}), create: async () => {}, getWhisperRecipients: () => []};
  foundry.applications.api.DialogV2.input = async ({ok}) => { labels.push(ok.label); return {10: "1"}; };
  globalThis.game = {user: {isGM: false}, combats: [], i18n: {localize: key => key, format: (key, data) => `${key}:${data.name}`}, settings: {get: () => rulesVersion},
    wildpath: {dying: {restHours: async (actor, count) => void hours.push(count)}, automation: {report: async event => void reports.push(event)}}};
  // Its Hit Dice heal their largest face, so nothing is rolled.
  const fighter = health => {
    const sheet = Object.create(WildPathActorSheet.prototype);
    const actor = Object.assign(new WildPathActor(), {uuid: "Actor.fighter", name: "Ana", effects: [], items: [], statuses: new Set(), flags: {}});
    actor.allApplicableEffects = () => [];
    sheet.actor = actor;
    const system = {abilities: {fortitude: {value: 10}}, resources: {health: {value: health, max: 40}},
      pools: [{id: "hit-die.d10", value: 3, max: 3}, {id: "second-wind", value: 0, max: 3}]};
    return {sheet, actor: Object.assign(actor, {system, toObject: () => structuredClone({system}),
      getRollOutcomes: () => [{outcome: "maximum"}], getGrantedResources: () => [{id: "second-wind", label: "Second Wind", regain: {shortRest: 1}}],
      update: async updates => { if ( updates["system.pools"] ) system.pools = updates["system.pools"];
        system.resources.health.value = updates["system.resources.health.value"] ?? system.resources.health.value; }})};
  };
  const state = ({system}) => [system.resources.health.value, ...system.pools.map(pool => pool.value)];
  try {
    const {restParty} = await import("../module/applications/party-rest.mjs");
    const party = fighter(1);
    await restParty("shortRest", {actors: [party.actor], time: null});
    await actions.spendHitDice.call(party.sheet, {}, {dataset: {}});
    assert.deepEqual(state(party.actor), [11, 2, 1], "one Hit Die, one Second Wind");
    assert.deepEqual([reports, labels], [["rest.completed"], ["WILDPATH.SHEET.SpendHitDice"]]);

    warned.length = labels.length = reports.length = hours.length = 0;
    const down = fighter(0);
    await actions.rest.call(down.sheet, {}, {dataset: {recovery: "shortRest"}});
    assert.deepEqual([state(down.actor), labels, reports, hours, warned], [[0, 3, 0], [], [], [1], ["WILDPATH.REST.NoBenefit:Ana"]]);
    await actions.spendHitDice.call(down.sheet, {}, {dataset: {}});
    assert.deepEqual([state(down.actor), labels, warned.length], [[0, 3, 0], [], 2]);

    // A world limit of one Short Rest: the second gives nothing and bars its Hit Dice, until a Long Rest.
    game.settings.get = (_scope, key) => (key === "shortRestLimit") ? 1 : rulesVersion;
    warned.length = labels.length = 0;
    const tired = fighter(1);
    tired.actor.setFlag = async (_scope, key, value) => { tired.actor.flags = {wildpath: {[key]: value}}; };
    await actions.rest.call(tired.sheet, {}, {dataset: {recovery: "shortRest"}});
    await actions.spendHitDice.call(tired.sheet, {}, {dataset: {}});
    assert.deepEqual([state(tired.actor), labels.length, warned], [[21, 1, 1], 2, []], "the one it took, and its Hit Dice after it");
    await restParty("shortRest", {actors: [tired.actor], time: null});
    await actions.spendHitDice.call(tired.sheet, {}, {dataset: {}});
    assert.deepEqual([state(tired.actor), labels.length, warned], [[21, 1, 1], 2, ["WILDPATH.REST.NoMoreShort:Ana", "WILDPATH.REST.NoMoreShort:Ana"]]);
    assert.deepEqual([tired.actor.restBenefits("shortRest", {limited: false}), tired.actor.restBenefits("longRest")], [true, true], "not an Action's benefits, nor a Long Rest");
    let written;
    tired.actor.update = async updates => { written = updates; };
    tired.actor.toggleCondition = async () => {};
    await tired.actor.rest("longRest");
    assert.equal(written["flags.wildpath.shortRests"], 0);
    game.settings.get = () => rulesVersion;
    warned.length = labels.length = 0;

    rulesVersion = "2014";
    await actions.rest.call(down.sheet, {}, {dataset: {recovery: "shortRest"}});
    assert.deepEqual([state(down.actor), labels], [[10, 2, 1], ["WILDPATH.SHEET.ShortRest"]], "2014: only a Long Rest asks for 1 Hit Point");
    assert.equal(fighter(0).actor.restBenefits("longRest"), false);
  } finally {
    globalThis.game = kept.game;
    foundry.applications.api.DialogV2.input = kept.dialog;
    delete globalThis.ChatMessage;
  }
});

test("an Item dropped on a crafting facility is stored only if it can be crafted", async () => {
  warned.length = 0;
  const {sheet} = sheetOf(null);
  const stored = [];
  const smithy = {type: "facility", name: "Smithy", system: {order: "craft"}, update: async data => void stored.push(data["system.current.craft"])};
  sheet.actor.items.get = () => smithy;
  const event = {target: {closest: () => ({dataset: {itemId: "smithy"}})}};
  const drop = (uuid, type, system, flags={}) => sheet._onDropItem(event, {uuid, name: uuid, type, system, flags: {wildpath: flags}, parent: null});
  await drop("Fireball", "action", {});
  await drop("Orb", "gear", {price: 0, rarity: "artifact"});
  assert.deepEqual([stored, warned.length], [[], 2]);
  await drop("Dagger", "gear", {price: 2});
  await drop("Longbow", "action", {}, {price: 50});
  assert.deepEqual([stored, warned.length], [["Dagger", "Longbow"], 2]);
});

test("an enchanted Item handed over from another creature moves: its original is deleted as no ending of its enchantments", async () => {
  const {sheet} = sheetOf(null);
  const deletes = [];
  const binding = {id: "vessel", flags: {wildpath: {enchantment: {key: "vessel", creatorRef: "Actor.wizard"}}}};
  const gem = {type: "gear", parent: {documentName: "Actor", uuid: "Actor.wizard", isOwner: true, items: []}, effects: [binding],
    created: {type: "gear", system: {}, effects: [binding]}, delete: async options => void deletes.push(options)};
  await sheet._onDropItem({}, gem);
  assert.deepEqual(deletes, [{wildpath: {ended: false}}]);
});

test("an object handed over moves with its other forms; a refused creation, a feature, a second copy and a compendium's keep theirs", async () => {
  const {sheet} = sheetOf(null);
  let deleted = [];
  const holder = {documentName: "Actor", uuid: "Actor.fighter", isOwner: true};
  const make = (name, {type="action", parent=holder, source="sword", created={type, system: {}, effects: []}, flags={price: 15}}={}) => ({name, type, parent, created, system: {},
    effects: [], flags: {wildpath: {...flags, source: {id: source}}}, _stats: {compendiumSource: `pack.${name}`}, delete: async () => void deleted.push(name)});
  const sword = make("Longsword");
  holder.items = [sword, make("Longsword"), make("Longsword (Two-Handed)"), make("Longsword (Two-Handed)"), make("Potion", {source: "potion"}),
    make("Technique", {flags: {}})];
  const drop = async item => { deleted = []; await sheet._onDropItem({}, item); return deleted; };
  assert.deepEqual(await drop(sword), ["Longsword", "Longsword (Two-Handed)"], "one of each form, not the second sword");
  assert.deepEqual(await drop(holder.items[4]), ["Potion"]);
  assert.deepEqual(await drop(make("Rope", {type: "gear", source: "rope", flags: {}})), ["Rope"]);
  assert.deepEqual(await drop(make("Longsword", {created: null})), [], "nothing arrived, so nothing leaves");
  assert.deepEqual(await drop(make("Second Wind", {type: "feature", flags: {}})), []);
  assert.deepEqual(await drop(make("Fireball", {flags: {price: 4000, grantedBy: "wand"}})), []);
  assert.deepEqual(await drop(make("Longsword", {parent: null})), [], "from the Items directory");
  assert.deepEqual(await drop(make("Longsword", {parent: {...holder, pack: "wildpath.creatures"}})), []);
});

test("a creature with three attuned Items attunes no fourth, until it ends one or its rules give another", async () => {
  const {sheet} = sheetOf(null);
  const ring = (id, attunement) => ({id, name: id, effects: [], system: {attunement, ruleElements: []},
    async update(changes) { this.system.attunement = changes["system.attunement"]; }});
  const items = [ring("a", "attuned"), ring("b", "attuned"), ring("c", "attuned"), ring("d", "required")];
  sheet.actor.items = Object.assign(items, {get: id => items.find(item => item.id === id)});
  let more = 0;
  sheet.actor.getStatistic = key => ({totalModifier: (key === "attunement.max") ? more : 0});
  const toggle = async id => {
    await actions.toggleAttuned.call(sheet, {}, {dataset: {}, closest: () => ({dataset: {itemId: id}})});
    return items.map(item => item.system.attunement === "attuned").map(Number).join("");
  };
  warned.length = 0;
  assert.equal(await toggle("d"), "1110");
  assert.match(warned.join(), /^WILDPATH\.SHEET\.AttuneLimit/u);
  assert.equal(await toggle("a"), "0110", "ending one is never refused");
  assert.equal(await toggle("d"), "0111");
  assert.equal(await toggle("a"), "0111", "again three");
  more = 1;
  assert.equal(await toggle("a"), "1111");
  assert.equal(warned.length, 2);
});

test("a player can't take off or unattune what holds itself to its creature, nor drag it to another; the GM can", async () => {
  const {sheet} = sheetOf(null);
  const helm = {id: "helm", name: "helm", type: "gear", effects: [], created: {type: "gear", system: {}, effects: []}, delete: async () => void changed.push("deleted"),
    system: {active: true, attunement: "attuned", ruleElements: [{schemaVersion: 1, id: "hold", type: "Unremovable", data: {}}]}, update: async changes => void changed.push(Object.keys(changes)[0])};
  const changed = [];
  sheet.actor.items = Object.assign([helm], {get: () => helm});
  const target = {dataset: {}, closest: () => ({dataset: {itemId: "helm"}})};
  const both = async () => { for ( const name of ["toggleEquipped", "toggleAttuned"] ) await actions[name].call(sheet, {}, target); };
  warned.length = 0;
  await both();
  helm.parent = {documentName: "Actor", uuid: "Actor.other", isOwner: true, items: [helm], statuses: new Set(), system: {}};
  const {receiveItem} = await import("../module/applications/hand-over.mjs");
  assert.equal((await receiveItem(sheet.actor, helm, async () => assert.fail("no copy is made"))).created, null);
  assert.deepEqual([changed, warned.map(text => text.split(":")[0])], [[], Array(3).fill("WILDPATH.SHEET.Unremovable")]);
  game.user.isGM = true;
  try { await both(); } finally { game.user.isGM = false; }
  assert.deepEqual(changed, ["system.active", "system.attunement"]);
});

test("on an item that holds itself, a player still unattunes a binding that does not, and never one that does", async () => {
  const {sheet} = sheetOf(null);
  const hold = {schemaVersion: 1, id: "hold", type: "Unremovable", data: {}};
  const done = [];
  const binding = (id, ...ruleElements) => ({id, system: {ruleElements}, flags: {wildpath: {enchantment: {attunement: "attuned"}}},
    update: async () => void done.push(`${id} unattuned`), delete: async () => void done.push(`${id} ended`)});
  const bindings = [binding("charm"), binding("curse", hold)];
  const sword = {id: "sword", name: "sword", type: "gear", system: {active: true, attunement: "", ruleElements: [hold]},
    effects: Object.assign(bindings, {get: id => bindings.find(each => each.id === id)})};
  for ( const each of bindings ) each.parent = sword;
  sheet.actor.items = Object.assign([sword], {get: () => sword});
  for ( const effectId of ["charm", "curse"] ) for ( const name of ["toggleAttuned", "endEnchantment"] ) {
    await actions[name].call(sheet, {}, {dataset: {effectId}, closest: () => ({dataset: {itemId: "sword"}})});
  }
  assert.deepEqual(done, ["charm unattuned", "charm ended"]);
});

test("a subclass is refused without its class or a second time, and taken otherwise", async () => {
  const {sheet} = sheetOf(null);
  const champion = {name: "Champion", type: "subclass", parent: null, system: {identifier: "champion", classIdentifier: "fighter"}};
  const drop = async (...items) => {
    warned.length = dropped.length = 0;
    sheet.actor.items = Object.assign(items, {get: () => null});
    await sheet._onDropItem({}, champion);
    return [dropped.length, warned.map(message => message.split(":")[0])];
  };
  const fighter = {name: "Fighter", type: "class", system: {identifier: "fighter"}};
  assert.deepEqual(await drop(), [0, ["WILDPATH.LEVELUP.SubclassNoClass"]]);
  assert.deepEqual(await drop({name: "Wizard", type: "class", system: {identifier: "wizard"}}), [0, ["WILDPATH.LEVELUP.SubclassNoClass"]]);
  assert.deepEqual(await drop(fighter), [1, []]);
  assert.deepEqual(await drop({name: "Fighter", type: "class", system: {}}), [1, []], "a class without an identifier goes by its name");
  assert.deepEqual(await drop(fighter, {...champion}), [0, ["WILDPATH.LEVELUP.SubclassTwice"]]);
  champion.system = {identifier: "champion", classIdentifier: "", classIdentifiers: ["bard", "fighter"]};
  assert.deepEqual(await drop(), [0, ["WILDPATH.LEVELUP.SubclassNoClass"]], "one of several classes, none of them there");
  assert.deepEqual(await drop(fighter), [1, []], "one of its classes is there");
  champion.system = {identifier: "champion", classIdentifier: ""};
  assert.deepEqual(await drop(), [1, []], "a subclass that names no class");
});
