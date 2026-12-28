/**
 * Foundry's own icons (its public/icons) for converted documents that bring no picture of their own: a stat block by its
 * name and creature type, a class or subclass by its identifier. The Token shows the same picture (Foundry's default).
 */

/**
 * The first row whose `types` (when given) hold the creature's type and whose `words` (when given) hold a word of its name
 * wins, so the narrower rows come first. The last row takes everything else.
 */
export const CREATURE_ICONS = Object.freeze([
  // Types whose name words mean something else elsewhere (a Fire Giant is no fire, a Warhorse Skeleton no horse).
  {types: ["undead"], words: "skeleton", icon: "icons/commodities/bones/skull-hollow-grey.webp"},
  {types: ["undead"], words: "zombie ghoul ghast mummy wight", icon: "icons/creatures/magical/spirit-undead-ghost-tan-teal.webp"},
  {types: ["undead"], words: "ghost specter wraith shadow", icon: "icons/creatures/magical/spirit-undead-ghost-blue.webp"},
  {types: ["undead"], words: "wisp", icon: "icons/creatures/magical/spirit-mischief-fire-blue.webp"},
  {types: ["undead"], words: "vampire", icon: "icons/creatures/mammals/bat-giant-tattered-purple.webp"},
  {types: ["undead"], words: "lich", icon: "icons/magic/unholy/silhouette-robe-evil-power.webp"},
  {types: ["undead"], words: "claws", icon: "icons/commodities/bones/bones-hand-grey.webp"},
  {types: ["undead"], icon: "icons/creatures/magical/spirit-undead-masked-blue.webp"},
  {types: ["giant"], words: "troll", icon: "icons/creatures/magical/humanoid-silhouette-green.webp"},
  {types: ["giant"], icon: "icons/creatures/magical/humanoid-giant-forest-blue.webp"},
  {types: ["dragon"], words: "turtle", icon: "icons/creatures/reptiles/turtle-shell-glowing-green.webp"},
  {types: ["dragon"], words: "kobold", icon: "icons/creatures/eyes/lizard-single-slit-green.webp"},
  {types: ["dragon"], words: "red gold brass", icon: "icons/creatures/abilities/dragon-fire-breath-orange.webp"},
  {types: ["dragon"], words: "white silver", icon: "icons/creatures/abilities/dragon-ice-breath-blue.webp"},
  {types: ["dragon"], words: "black copper", icon: "icons/creatures/abilities/dragon-breath-purple.webp"},
  {types: ["dragon"], words: "green", icon: "icons/creatures/reptiles/serpent-horned-green.webp"},
  {types: ["dragon"], words: "blue bronze", icon: "icons/creatures/reptiles/dragon-horned-blue.webp"},
  {types: ["dragon"], icon: "icons/creatures/reptiles/dragon-winged-blue.webp"},
  {types: ["humanoid"], words: "scout", icon: "icons/environment/people/archer.webp"},
  {types: ["humanoid"], words: "guard infantry", icon: "icons/environment/people/spearfighter.webp"},
  {types: ["humanoid"], words: "knight veteran gladiator", icon: "icons/environment/people/infantry-armored.webp"},
  {types: ["humanoid"], words: "berserker", icon: "icons/environment/people/infantry.webp"},
  {types: ["humanoid"], words: "archmage mage", icon: "icons/equipment/head/hat-pointed-leather-blue.webp"},
  {types: ["humanoid"], words: "priest", icon: "icons/environment/people/cleric-grey.webp"},
  {types: ["humanoid"], words: "cultist", icon: "icons/environment/people/cleric-orange.webp"},
  {types: ["humanoid"], words: "druid", icon: "icons/magic/nature/leaf-hand-green.webp"},
  {types: ["humanoid"], words: "bandit", icon: "icons/equipment/head/hood-leather-orange-mask.webp"},
  {types: ["humanoid"], words: "pirate", icon: "icons/equipment/head/hat-tricorn-pirate-black.webp"},
  {types: ["humanoid"], words: "assassin spy", icon: "icons/equipment/head/hood-cowl-mask-purple.webp"},
  {types: ["humanoid"], words: "tough", icon: "icons/skills/melee/unarmed-punch-fist.webp"},
  {types: ["humanoid"], words: "vampire", icon: "icons/creatures/mammals/bat-giant-tattered-purple.webp"},
  {types: ["humanoid"], icon: "icons/environment/people/commoner.webp"},
  {types: ["construct"], words: "armor", icon: "icons/equipment/head/greathelm-slotted-steel.webp"},
  {types: ["construct"], words: "golem", icon: "icons/creatures/magical/construct-golem-stone-blue.webp"},
  {types: ["construct"], words: "homunculus", icon: "icons/creatures/magical/construct-gargoyle-stone-gray.webp"},
  {types: ["fey"], words: "goblin", icon: "icons/creatures/magical/humanoid-silhouette-dashing-blue.webp"},
  {types: ["fey"], words: "hobgoblin bugbear", icon: "icons/commodities/bones/skull-tusked-grey.webp"},
  {types: ["fey"], words: "centaur", icon: "icons/environment/people/cavalry.webp"},
  {types: ["fey"], words: "dryad", icon: "icons/magic/nature/tree-spirit-green.webp"},
  {types: ["fey"], words: "satyr", icon: "icons/creatures/mammals/goat-horned-blue.webp"},
  {types: ["fey", "fiend"], words: "hag", icon: "icons/creatures/magical/humanoid-silhouette-green.webp"},
  {types: ["fiend"], words: "imp quasit dretch lemure", icon: "icons/creatures/unholy/demon-fire-imp.webp"},
  {types: ["fiend"], words: "balor pit horned", icon: "icons/creatures/unholy/demon-fire-horned-winged-roar.webp"},
  {types: ["fiend"], words: "succubus incubus erinyes marilith lamia", icon: "icons/creatures/unholy/demon-female-succubus-orange.webp"},
  {types: ["fiend"], words: "gnoll", icon: "icons/creatures/mammals/humanoid-wolf-dog-blue.webp"},
  {types: ["fiend"], words: "rakshasa", icon: "icons/creatures/mammals/humanoid-cat-skulking-teal.webp"},
  {types: ["fiend"], words: "devil", icon: "icons/creatures/unholy/demon-winged-horned-orange.webp"},
  // Animals, and what looks like one (a Wolf Spider is a spider).
  {words: "spider drider ettercap", icon: "icons/creatures/invertebrates/spider-web-red.webp"},
  {words: "bats", icon: "icons/creatures/mammals/bats-movement-flying-purple.webp"},
  {words: "bat", icon: "icons/creatures/mammals/bat-movement-flying-purple.webp"},
  {words: "owl", icon: "icons/creatures/birds/raptor-owl-flying-moon.webp"},
  {words: "raven ravens vulture", icon: "icons/creatures/birds/corvid-watchful-glowing-green.webp"},
  {words: "eagle hawk roc pteranodon griffon hippogriff", icon: "icons/creatures/birds/raptor-hawk-flying.webp"},
  {words: "beak cockatrice", icon: "icons/creatures/birds/chicken-hen-white.webp"},
  {words: "harpy", icon: "icons/creatures/abilities/wings-birdlike-blue.webp"},
  {words: "wolf worg werewolf jackal hyena", icon: "icons/creatures/mammals/wolf-howl-moon-gray.webp"},
  {words: "dog mastiff hound", icon: "icons/creatures/mammals/wolf-shadow-black.webp"},
  {words: "lion sphinx manticore chimera", icon: "icons/creatures/abilities/lion-roar-yellow.webp"},
  {words: "tiger weretiger", icon: "icons/creatures/abilities/cougar-roar-rush-orange.webp"},
  {words: "panther", icon: "icons/creatures/abilities/cougar-pounce-stalk-black.webp"},
  {words: "cat", icon: "icons/creatures/mammals/cat-hunched-glowing-red.webp"},
  {words: "bear werebear owlbear", icon: "icons/creatures/abilities/bear-roar-bite-brown.webp"},
  {words: "boar wereboar", icon: "icons/creatures/mammals/livestock-pig-green.webp"},
  {words: "rat rats wererat weasel badger", icon: "icons/creatures/mammals/rodent-rat-diseaed-gray.webp"},
  {words: "unicorn", icon: "icons/creatures/mammals/unicorn-horned-white.webp"},
  {words: "pegasus", icon: "icons/environment/creatures/horse-white.webp"},
  {words: "horse warhorse pony mule camel steed nightmare", icon: "icons/environment/creatures/horse-brown.webp"},
  {words: "deer elk", icon: "icons/creatures/mammals/deer-antlers-green.webp"},
  {words: "goat", icon: "icons/creatures/mammals/goat-horned-blue.webp"},
  {words: "minotaur gorgon", icon: "icons/creatures/mammals/bull-horned-blue.webp"},
  {words: "rhinoceros triceratops hippopotamus elephant mammoth", icon: "icons/creatures/mammals/ox-buffalo-horned-green.webp"},
  {words: "frog toad", icon: "icons/creatures/amphibians/frog-confused-green-blue.webp"},
  {words: "crocodile allosaurus tyrannosaurus tarrasque", icon: "icons/creatures/reptiles/lizard-mouth-glowing-red.webp"},
  {words: "lizard basilisk behir ankylosaurus plesiosaurus", icon: "icons/creatures/reptiles/lizard-iguana-green.webp"},
  {words: "archelon", icon: "icons/creatures/reptiles/turtle-shell-glowing-green.webp"},
  {words: "snake snakes naga medusa couatl hydra", icon: "icons/creatures/reptiles/snake-fangs-bite-green-yellow.webp"},
  {words: "scorpion", icon: "icons/creatures/invertebrates/scorpion-yellow.webp"},
  {words: "crab chuul", icon: "icons/creatures/fish/crab-blue-purple.webp"},
  {words: "octopus", icon: "icons/creatures/fish/octopus-pink.webp"},
  {words: "kraken", icon: "icons/creatures/fish/squid-kraken-teal.webp"},
  {words: "shark whale", icon: "icons/creatures/fish/fish-shark-swimming.webp"},
  {words: "piranha piranhas seahorse", icon: "icons/creatures/fish/fish-bluefin-yellow-blue.webp"},
  {words: "sahuagin merrow merfolk", icon: "icons/creatures/fish/fish-man-eye-green.webp"},
  {words: "fly insect insects stirge", icon: "icons/creatures/invertebrates/wasp-swarm-attack.webp"},
  {words: "beetle ankheg bulette rust", icon: "icons/creatures/invertebrates/beetle-stag-yellow-green.webp"},
  {words: "remorhaz", icon: "icons/creatures/invertebrates/centipede-brown.webp"},
  {words: "worm", icon: "icons/environment/creatures/bug-worm-teeth-green.webp"},
  {words: "doppelganger", icon: "icons/creatures/magical/humanoid-silhoette-alien-gray.webp"},
  {words: "mimic chest", icon: "icons/containers/chest/chest-worn-oak-tan.webp"},
  // Elements, and what a spell or item makes.
  {words: "fire magma magmin efreeti azer salamander", icon: "icons/creatures/magical/spirit-fire-orange.webp"},
  {words: "ice", icon: "icons/creatures/magical/spirit-mischief-fire-ice-blue.webp"},
  {words: "water", icon: "icons/magic/water/elemental-water.webp"},
  {words: "air dust steam djinni stalker", icon: "icons/magic/air/wind-tornado-funnel-blue.webp"},
  {words: "earth xorn", icon: "icons/creatures/magical/spirit-earth-stone-magma-yellow.webp"},
  {words: "gargoyle", icon: "icons/environment/creatures/gargoyle-grey-stone.webp"},
  {words: "sword weapon", icon: "icons/skills/melee/sword-engraved-glow-purple.webp"},
  {words: "whip", icon: "icons/weapons/misc/whip-leather.webp"},
  {words: "hand", icon: "icons/magic/unholy/hand-light-pink.webp"},
  {words: "light", icon: "icons/magic/light/orb-lightbulb-gray.webp"},
  {words: "carpet rug", icon: "icons/magic/air/wind-stream-blue-gray.webp"},
  // The rest of each creature type.
  {types: ["aberration"], words: "mouther", icon: "icons/creatures/abilities/mouth-teeth-long-red.webp"},
  {types: ["aberration"], words: "grimlock", icon: "icons/creatures/eyes/humanoid-single-blind.webp"},
  {types: ["aberration"], icon: "icons/creatures/tentacles/tentacle-eyes-yellow-pink.webp"},
  {types: ["beast"], icon: "icons/creatures/abilities/paw-print-yellow.webp"},
  {types: ["celestial"], icon: "icons/magic/holy/angel-winged-humanoid-blue.webp"},
  {types: ["construct"], icon: "icons/creatures/magical/construct-golem-robot-blue.webp"},
  {types: ["elemental"], icon: "icons/creatures/magical/spirit-fire-yellow.webp"},
  {types: ["fey"], icon: "icons/creatures/magical/fae-fairy-winged-glowing-green.webp"},
  {types: ["fiend"], icon: "icons/creatures/unholy/demon-horned-black-yellow.webp"},
  {types: ["monstrosity"], icon: "icons/environment/creatures/monster-barbed-carapace-purple.webp"},
  {types: ["ooze"], words: "cube", icon: "icons/creatures/slimes/slime-bubble-teal.webp"},
  {types: ["ooze"], words: "black", icon: "icons/creatures/slimes/bubbling-purple.webp"},
  {types: ["ooze"], icon: "icons/creatures/slimes/slime-face-melting-green.webp"},
  {types: ["plant"], words: "fungus", icon: "icons/magic/nature/mushroom-glow-red.webp"},
  {types: ["plant"], words: "shrub tree treant", icon: "icons/magic/nature/tree-animated-smile.webp"},
  {types: ["plant"], icon: "icons/magic/nature/root-vines-face-glow-green.webp"},
  {types: ["vehicle"], icon: "icons/environment/settlement/ship.webp"},
  {icon: "icons/creatures/magical/humanoid-silhouette-glowing-pink.webp"}
].map(({words, ...row}) => Object.freeze({...row, ...(words ? {words: words.split(" ")} : {})})));

/** The icon of a stat block named `name`, of the creature type `type` ("vehicle" for a vehicle). */
export function creatureIcon(name, type) {
  const words = new Set(String(name ?? "").toLowerCase().split(/[^a-z]+/u));
  return CREATURE_ICONS.find(row => (!row.types || row.types.includes(type)) && (!row.words || row.words.some(word => words.has(word)))).icon;
}

/** A class's icon, by its identifier. */
export const CLASS_ICONS = Object.freeze({
  barbarian: "icons/weapons/axes/axe-battle-black.webp", bard: "icons/tools/instruments/lute-gold-brown.webp",
  cleric: "icons/magic/holy/prayer-hands-glowing-yellow.webp", druid: "icons/magic/nature/leaf-oak-wreath-glow-green.webp",
  fighter: "icons/skills/melee/weapons-crossed-swords-white-blue.webp", monk: "icons/skills/melee/unarmed-punch-fist-blue.webp",
  paladin: "icons/skills/melee/sword-winged-holy-orange.webp", ranger: "icons/environment/people/archer.webp",
  rogue: "icons/skills/melee/weapons-crossed-daggers-orange.webp", sorcerer: "icons/magic/fire/elemental-fire-humanoid.webp",
  warlock: "icons/magic/unholy/silhouette-robe-evil-glow.webp", wizard: "icons/sundries/books/book-embossed-jewel-gold-purple.webp"
});
/** The generic icons: of a class not listed, and of every subclass, so neither is taken for the other. */
export const CLASS_ICON = "icons/svg/book.svg";
export const SUBCLASS_ICON = "icons/svg/upgrade.svg";

/** The icon of a class or subclass (`type`) without a picture of its own. */
export const progressionIcon = (type, identifier) => (type === "subclass") ? SUBCLASS_ICON
  : (CLASS_ICONS[identifier] ?? CLASS_ICON);
