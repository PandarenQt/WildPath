/**
 * A stranger's first start: one card for the GM of a new world, with where to read what to do first, and the guide itself
 * under Configure Settings, for everyone.
 */
export const GUIDE_UUID = "Compendium.wildpath.guide.JournalEntry.wildpathGuide000";

/** The guide's page number `n` (scripts/content/build-guide.mjs names them), at the heading whose slug is `heading`. */
const page = (n, heading) => `${GUIDE_UUID}.JournalEntryPage.wpGuidePage${String(n).padStart(5, "0")}${heading ? `#${heading}` : ""}`;

/** The card's lines (WILDPATH.WELCOME.*), each with the part of the guide it links to. */
export const WELCOME_LINKS = Object.freeze({
  Characters: page(3, "making-a-character"),
  Scene: page(5, "lighting-a-scene"),
  Fight: page(5, "a-first-fight"),
  Settings: page(8)
});

/** Whisper the GMs of a new world their first steps, from the active GM's client: once, as its next start is not its first. */
export async function welcome({game=globalThis.game, ChatMessage=globalThis.ChatMessage}={}) {
  if ( game.users.activeGM !== game.user ) return;
  const text = key => game.i18n.localize(`WILDPATH.WELCOME.${key}`);
  const lines = Object.entries(WELCOME_LINKS).map(([key, uuid]) => `<li>${text(key)} @UUID[${uuid}]{${text(`${key}Link`)}}</li>`);
  await ChatMessage.create({content: `<h3>${text("Title")}</h3><ul>${lines.join("")}</ul><p>${text("Compendiums")}</p>`,
    whisper: ChatMessage.getWhisperRecipients("GM").map(user => user.id), flags: {wildpath: {welcome: true}}});
}

/** Gives that card, as a GM's chat shows it, the button that opens the settings. */
export function onWelcomeCardRender(message, html, {game=globalThis.game}={}) {
  if ( !message.flags?.wildpath?.welcome || !game.user?.isGM ) return;
  const button = document.createElement("button");
  button.type = "button";
  button.className = "wildpath-chat-button";
  button.textContent = game.i18n.localize("WILDPATH.WELCOME.OpenSettings");
  button.addEventListener("click", () => void new foundry.applications.settings.SettingsConfig({initialCategory: "system"}).render({force: true}));
  (html.querySelector(".message-content") ?? html).append(button);
}

/** The settings window's button that opens the guide. Foundry takes an application there and renders it: this one opens the journal. */
export function registerGuideMenu() {
  class WildPathGuide extends foundry.applications.api.ApplicationV2 {
    /** @override */
    async render() {
      (await fromUuid(GUIDE_UUID))?.sheet.render({force: true});
      return this;
    }
  }
  game.settings.registerMenu("wildpath", "guide", {name: "WILDPATH.PACKS.Guide", label: "WILDPATH.WELCOME.OpenGuide",
    hint: "WILDPATH.WELCOME.GuideHint", icon: "fa-solid fa-book-open", type: WildPathGuide, restricted: false});
}
