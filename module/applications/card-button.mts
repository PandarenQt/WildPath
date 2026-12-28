/** Adds a button to a chat card as this client shows it (`html`, a `renderChatMessageHTML` hook's), and returns it. */
export function cardButton(html: HTMLElement, label: string, onClick: () => unknown): HTMLButtonElement {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "wildpath-chat-button";
  button.textContent = label;
  button.addEventListener("click", () => void onClick());
  (html.querySelector?.(".message-content") ?? html).append(button);
  return button;
}
