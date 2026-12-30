---
name: Wild Path
description: Parchment-and-ink windows and an ink-dark, lantern-lit HUD for an automated 5e system in Foundry VTT.
colors:
  verdigris: "#2f6f68"
  verdigris-contrast: "#ffffff"
  verdigris-tint: "rgba(47, 111, 104, 0.14)"
  lantern-gold: "#e0b44c"
  focus-brass: "#a0711f"
  parchment: "#f3ead7"
  parchment-light: "#faf5e9"
  vellum: "#fffdf6"
  ink: "#2a2219"
  faded-ink: "#6a5d4c"
  ink-rule: "rgba(88, 70, 46, 0.35)"
  ink-rule-strong: "rgba(88, 70, 46, 0.65)"
  ochre-warning: "#8a5f23"
  ochre-tint: "rgba(138, 95, 35, 0.12)"
  oxblood-danger: "#8a3434"
  moss-success: "#2f6b3a"
  hud-ink: "rgba(28, 23, 18, 0.92)"
  hud-parchment: "#f2e8d5"
  hud-faded: "rgba(242, 232, 213, 0.7)"
  hud-health: "#4caf50"
  hud-action: "#7fd18b"
  hud-bonus: "#ff9f68"
  hud-reaction: "#c3a6ff"
  hud-health-track: "#5a1e1e"
typography:
  headline:
    fontFamily: "Signika, sans-serif"
    fontSize: "1.45rem"
    fontWeight: 700
    letterSpacing: "0"
  title:
    fontFamily: "Signika, sans-serif"
    fontSize: "1rem"
    fontWeight: 800
    letterSpacing: "0"
  body:
    fontFamily: "Signika, sans-serif"
    fontWeight: 400
  row-name:
    fontFamily: "Signika, sans-serif"
    fontWeight: 700
  label:
    fontFamily: "Signika, sans-serif"
    fontSize: "0.78rem"
    fontWeight: 800
  detail:
    fontFamily: "Signika, sans-serif"
    fontSize: "0.75rem"
    fontWeight: 400
  hud:
    fontFamily: "Signika, sans-serif"
    fontSize: "0.85rem"
    fontWeight: 400
  hud-small:
    fontFamily: "Signika, sans-serif"
    fontSize: "0.75rem"
    fontWeight: 400
  mono:
    fontFamily: "monospace"
    fontSize: "0.8rem"
rounded:
  badge: "3px"
  card: "4px"
  control: "6px"
  panel: "8px"
  pill: "999px"
spacing:
  xs: "0.25rem"
  sm: "0.35rem"
  md: "0.5rem"
  lg: "0.75rem"
components:
  button:
    backgroundColor: "{colors.parchment-light}"
    textColor: "{colors.ink}"
    rounded: "{rounded.control}"
    height: "1.9rem"
  button-hover:
    backgroundColor: "{colors.vellum}"
    textColor: "{colors.ink}"
  button-pressed:
    backgroundColor: "{colors.verdigris-tint}"
    textColor: "{colors.ink}"
  input:
    backgroundColor: "{colors.vellum}"
    textColor: "{colors.ink}"
  sheet-tab:
    textColor: "{colors.ink}"
    typography: "{typography.row-name}"
    rounded: "{rounded.control}"
    height: "2rem"
  sheet-tab-hover:
    backgroundColor: "{colors.verdigris-tint}"
    textColor: "{colors.ink}"
  sheet-nav:
    backgroundColor: "{colors.vellum}"
    rounded: "{rounded.panel}"
    padding: "0.25rem"
  summary-pill:
    backgroundColor: "{colors.parchment-light}"
    textColor: "{colors.faded-ink}"
    typography: "{typography.detail}"
    rounded: "{rounded.pill}"
    padding: "0 0.5rem"
    height: "1.35rem"
  sheet-section:
    rounded: "{rounded.panel}"
    padding: "0.75rem"
  sheet-row:
    backgroundColor: "{colors.parchment-light}"
    textColor: "{colors.ink}"
    rounded: "{rounded.control}"
    padding: "0.3rem 0.45rem"
    height: "2.6rem"
  chat-card:
    backgroundColor: "{colors.parchment-light}"
    textColor: "{colors.ink}"
    rounded: "{rounded.card}"
    padding: "4px 6px"
  outcome-badge:
    typography: "{typography.row-name}"
    rounded: "{rounded.badge}"
    padding: "0 0.375rem"
  hud-bar:
    backgroundColor: "{colors.hud-ink}"
    textColor: "{colors.hud-parchment}"
    typography: "{typography.hud}"
    rounded: "{rounded.control}"
    padding: "6px 8px"
  hud-carousel:
    backgroundColor: "{colors.hud-ink}"
    textColor: "{colors.hud-parchment}"
    typography: "{typography.hud-small}"
    rounded: "{rounded.control}"
    padding: "4px 8px"
  carousel-turn:
    rounded: "{rounded.card}"
    width: "56px"
---

# Design System: Wild Path

## Overview

**Creative North Star: "The Annotated Ledger"**

Wild Path's windows read like a ledger kept on parchment: ink text, thin ruled borders, and rows of facts about a
character, each one written by the engine and open to inspection. The page is warm and quiet so the numbers carry
the weight. Verdigris is the annotator's second ink, marking what can be followed (a link, a tab, a total the engine
worked out). Over the battle itself sits a different material: an ink-dark HUD, lit by Lantern Gold, that floats on
the scene without hiding it.

The look is fixed. Every colour a Wild Path surface shows is set in `styles/wildpath.css` on the `--wp-*` custom
properties, so sheets, dialogs and chat cards look the same under Foundry's light and dark themes. Density is
moderate: compact rows and small labels, enough room that a player reads a number in the middle of a turn without
hunting for it.

Controls are **tactile and confident**: things you press, not text you might click. They have a firm ink edge, a
lighter fill on hover, and a pressed state that tints and sinks by a pixel. They get that weight from fill and
border, never from shadows.

**Key Characteristics:**
- Parchment page, ink text, ruled borders: windows, dialogs and chat cards share one material.
- An ink-dark, translucent HUD (action bar, combat carousel) floats over the canvas, with Lantern Gold for the
  active thing.
- Flat surfaces separated by tone and borders, with no shadows.
- One interface face (Signika), with weight and size, not new fonts, setting the hierarchy.
- Every state shows in a form besides colour: dashed borders, strikethrough, opacity, or text.

## Colors

Warm, low-saturation parchment and ink, with one cool accent for the page and one warm light for the HUD.

### Primary
- **Verdigris** ({colors.verdigris}): links, content links, the hover and pressed border on every button, the
  Rules Inspector's selected entry, the actor's type pill, a ticked checkbox or radio button, and the effective ability scores the engine
  works out. On a filled control, its text or tick is {colors.verdigris-contrast}.
- **Verdigris Tint** ({colors.verdigris-tint}): the fill for a hovered sheet tab, the open tab of a window, a
  pressed button, a toggle that is on and a selected entry. Text on it stays Ink, because Verdigris text on its own tint falls under 4.5:1.

### Secondary
- **Lantern Gold** ({colors.lantern-gold}): HUD only. Today it marks the active turn in the combat carousel (a
  border plus a 15% fill); it is the HUD's accent for anything new that must catch the eye there.
- **Focus Brass** ({colors.focus-brass}): the 2px focus outline, offset 1px, on every focusable element in a Wild
  Path window or chat card. It holds at least 3:1 against Parchment, Parchment Light and Vellum. On the HUD, the
  focus outline is Lantern Gold.

### Neutral
- **Parchment** ({colors.parchment}): the window background.
- **Parchment Light** ({colors.parchment-light}): raised surfaces on the page, such as buttons, rows, pills, ability
  and resource cells, and chat cards.
- **Vellum** ({colors.vellum}): the brightest layer, used for inputs, selects, the sticky sheet nav and the focused
  actor name.
- **Ink** ({colors.ink}): all body text.
- **Faded Ink** ({colors.faded-ink}): hints, notes, row details, section labels and maximum values.
- **Ink Rule** ({colors.ink-rule}): borders and dividers on rows, cells, sections and cards.
- **Strong Ink Rule** ({colors.ink-rule-strong}): the edges of buttons and inputs (3:1 against the page, so a
  control reads as a control), the window scrollbar thumb, and the rail beside nested builder rules.
- **HUD Ink** ({colors.hud-ink}): the translucent ground of the action bar and carousel.
- **HUD Parchment** ({colors.hud-parchment}) and **HUD Faded** ({colors.hud-faded}): text and secondary text on the
  HUD.
- **HUD Health** ({colors.hud-health}) on **HUD Health Track** ({colors.hud-health-track}): the carousel's 4px
  health bar. The bar's length carries the value, and the tile's tooltip names it.

### Status
- **Ochre** ({colors.ochre-warning}): warnings, such as an encumbered load, an active condition's border, builder
  warnings, and the dashed edge around what a running resolution waits on. A sheet warning is a 1px Ochre border
  around an Ochre Tint ({colors.ochre-tint}) fill, which is also the active condition's fill.
- **Oxblood** ({colors.oxblood-danger}): errors, invalid fields (a 2px outline), failed death saves, and going over a
  limit.
- **Moss** ({colors.moss-success}): marked successful death saves.

### Named Rules
**The Two Inks Rule.** The page has one accent. Verdigris marks what can be followed or what the engine derived; it
never decorates. Lantern Gold belongs to the HUD and does not appear on parchment.

**The Own Palette Rule.** A Wild Path surface sets its own background and text colour, so it stays readable whatever
Foundry theme surrounds it.

## Typography

**Body Font:** Signika, read from Foundry V14's `--font-body` with a sans-serif fallback. V14 doesn't define
`--font-primary` where Wild Path reads it, so a rule that uses it falls back to the platform sans.
**Mono Font:** the system monospace, for the JSON editor and formula fields only
**Script Fonts:** Noto Runic, Ogham, Old Persian, Old Hungarian, Glagolitic, Tifinagh and Old Italic (OFL, `fonts/`),
used only to render text in a language the reader doesn't know.

**Character:** a single humanist sans used throughout. Hierarchy comes from weight (400 to 800) and a few small
uppercase labels, not from a second family.

### Hierarchy
- **Headline** (700, 1.45rem): the actor's name in the sheet header.
- **Title** (800, 1rem): section headings (`h3`) in every window, and chat card titles.
- **Body** (400, Foundry's base window size): running text and field values. Wild Path doesn't set this size.
- **Row Name** (700, body size): the name in a sheet row, sheet tabs, and outcome badges.
- **Label** (800, 0.78rem, uppercase, Faded Ink): sub-headings (`h4`) inside a section, in every window.
- **Detail** (400, 0.75rem, Faded Ink): the second line of a row and the summary pills. Written as the text is, never
  capitalized by the style.
- **HUD** (0.85rem on the action bar, 0.75rem on the carousel): smaller than the page, because the HUD floats over
  the scene.

### Named Rules
**The Weight Not Face Rule.** Add hierarchy with weight, size and case. A new font family is reserved for language
script. Headings in Wild Path windows and chat cards set Signika explicitly, so Foundry's display face doesn't leak
in.

## Layout

Windows are Foundry ApplicationV2 sheets: a vertical stack with a 0.75rem gap and 0.75rem padding.
An actor sheet scrolls to the edge of its window, so that padding is its only margin.

- **Spacing rhythm:** 0.25rem, 0.35rem, 0.5rem and 0.75rem. Tight groups (pills, rows, cells) use 0.35–0.4rem, and
  sections use 0.75rem.
- **Actor sheet:** a 72px portrait beside the name and summary pills. Below it is a sticky five-tab nav, then
  bordered sections. The overview fits its abilities and resources side by side where each gets 250px (room for the word Inspiration) (one column on a
  narrow sheet); the skills below them fill as many 240px columns as fit. An ability cell has the name and score on its first line; the save checkbox and the two
  roll buttons, each with its total, on its second. Features and Gear sit side by side only from 32rem each. Ability and resource cells use an auto-fit grid (140px and 230px
  minimums); a resource's name wraps rather than being cut.
- **Rows:** one line of icon, name and detail, then the commands as one group. Long names truncate with an
  ellipsis rather than wrapping; the detail wraps, so a damage formula or a reason always shows whole. The commands go
  below the name as a group before it gets less than 8rem (14rem where an enchantment has buttons there).
- **Narrow sheets (30rem or less):** a 56px portrait, narrower commands, and a nav whose tabs are each as
  wide as their label (0.85rem), so all five stay on one row at 380px. This is a container query on the
  sheet, not a media query: the sheet is a window, so its width has nothing to do with the screen's.
- **Touch:** sizes follow the pointer, never the screen width, so mouse users keep today's density.
  - Any touch screen (`any-pointer: coarse`), touchscreen laptops included: every target reaches 24px (WCAG 2.5.8).
  - A touch-first device (`pointer: coarse`, a tablet): action-bar buttons, sheet buttons, tabs, inputs and chat
    targets reach 44px. In the dense ability cells, roll buttons are at least 36px and checkboxes 32px, and the cells widen
    to 190px. A number that explains itself (the AC and Spell DC pills, a skill's modifier) keeps to 24px, so a pill stays a pill.
  - Nothing works only on hover. A tooltip that explains a state also opens on a click or tap.
- **HUD:** the action bar is fixed and centred 20px above Foundry's hotbar, whether that has one row or two
  (`--wp-hud-bottom`), at most 70vw wide. The landing page stands on the same line. The carousel is fixed at top
  centre, at most 60vw wide, and scrolls sideways when turns overflow.
- **Rules Inspector:** a 220px list beside the detail pane. The Bastion Map is a 15rem facility list beside a
  square grid. At 30rem or less, by the window's own width, the list stands above the detail or the grid.

## Elevation & Depth

Wild Path is flat. There are no shadows anywhere: one rule removes every box and text shadow Foundry gives a window's
content. Depth comes from tonal layering: Parchment for the page, Parchment
Light for raised surfaces, and Vellum for inputs and the sticky nav. Ink Rule borders separate the layers.
Sections sit on a 38% white wash over the page. The HUD is set apart by material rather than height: translucent
dark ink over the canvas.

### Named Rules
**The No-Shadow Rule.** Never use `box-shadow` for depth. Lift something with a lighter tone, a border, or (for
pressed controls) a heavier border or fill.

## Shapes

Corners are gently rounded, and their radius follows the size of the element:
- **Badges** ({rounded.badge}): outcome badges and odds chips.
- **Cards** ({rounded.card}): chat cards, row icons and carousel turns.
- **Controls** ({rounded.control}): buttons, rows, cells and HUD panels.
- **Panels** ({rounded.panel}): sheet sections and the nav.
- **Pills** ({rounded.pill}): summary chips. Condition stack counts are small rounded tabs on the icon's corner.

Borders are 1px Ink Rule throughout. A dashed border means "not available" or "empty". Death-save pips are
circles, on the action bar in the HUD colours.

## Components

### Buttons
Tactile and confident: a control you press.
- **Shape:** gently rounded ({rounded.control}), at least 1.9rem tall on the sheet.
- **Default:** a Parchment Light fill, Ink text, and a 1px Strong Ink Rule border.
- **Hover:** a Vellum fill and a Verdigris border (enabled buttons only), with a 120ms ease-out on colour.
- **Pressed:** a Verdigris Tint fill, a Verdigris border, and a 1px drop.
- **Focus:** a 2px Focus Brass outline, offset 1px.
- **Name:** a control repeated on every row carries its row's name for a screen reader ("Delete: Shield").
- **Disabled:** 55% opacity and a not-allowed cursor.
- **On:** a toggle that is on (Equipped, Attuned, Prepared) keeps the Verdigris Tint fill and Verdigris border; its label
  says the state too.
- **Text buttons:** a name that opens its Item, or a skill name, is a real button styled as bold text that
  underlines on hover or focus, so it stays keyboard-reachable.
- **HUD buttons** keep Foundry's dark core button without its glow, and take a Lantern Gold focus outline.

### Inputs / Fields
- **Style:** a Vellum fill, Ink text, and a 1px Strong Ink Rule border.
- **Focus:** a 2px Focus Brass outline. The inline actor name is borderless until focused, then gains a Verdigris
  border and a Vellum fill.
- **Error:** a 2px Oxblood outline (`aria-invalid`), with the message in Oxblood below the field.

### Navigation (sheet tabs)
- A sticky Vellum bar with 8px corners and five equal tabs in bold text. It sticks to the top edge of the window's content, on a
  square of Parchment, so what scrolls under it doesn't show at its corners.
- Hover and focus give a Verdigris Tint fill, and the text stays Ink.
- The item and effect sheets use Foundry's own tab bar. The open tab has a Verdigris Tint fill, a 1px Verdigris border
  and bold text.

### Item sheet header
- What each level of a class gives is a closed disclosure with a bold name, so the tabs and the description under it stay in
  sight. Three levels or fewer (a species, a background) start open.

### Rules Inspector
- A list of resolutions beside the detail. The selected entry has a Verdigris Tint fill, a 1px Verdigris edge and a
  bold label, so the selection never rests on colour alone. Statuses are in Faded Ink.
- The outcome comes first: attacks and saves, then the rolls, then what changed. What a number is made of is one line of Faded
  Ink under it.
- Stage names are small Vellum chips with an Ink Rule border, in a closed disclosure at the end.

### Pills
- Summary chips under the actor name: full pill radius, Parchment Light, Detail type in Faded Ink. The actor's type
  pill is bold Verdigris.

### Sheet Rows and Sections
- **Section:** an 8px-cornered bordered panel on a light wash, with a Title heading over a ruled line. A heading's count is a pill beside
  the name of what it counts, and its commands end the line; a list inside a section has the same line under a Label.
- **Row:** a Parchment Light row at least 2.6rem tall, with an icon, a name over a detail line, and its command buttons.
  Delete is the narrowest (2.75rem).
- **Unavailable action, switched-off effect:** a dashed border, a Faded Ink name and a picture at 55% opacity. The text
  and buttons never fade. The engine's reason is the row's detail line, which wraps so it shows whole. Gear that isn't
  equipped keeps its plain row: most of a pack isn't, so the Equipped toggle is what stands out.
- **Builder row** (a rule, damage or effect on the item and effect sheets): the row's look around fields that wrap, with
  its bin in the top right corner. Rules inside a rule have a line between them instead of a panel of their own.
- **Empty list:** a dashed-border row with the empty message in Faded Ink.

### Conditions
- 2.25rem icon tiles. An inactive condition sits at 42% opacity. An active one is fully opaque with an Ochre border
  and fill. A stack count sits in a small dark tab on the corner.

### Reaction Prompt
- Its title names the creature that may react.
- One full-width button per option, stacked: the reactions, then declining, then the GM's "give it back". Declining has the
  focus and comes first in Tab order, so Enter spends nothing and one Tab reaches the first reaction.
- A reaction spell's other slots are small buttons on its own line, by level, each named in full. A long list scrolls, and declining stays in sight.
- What may change a d20, before or after it, asks the same way; keeping the roll takes the place of declining.

### Action Choices
- A label with its field beside it. With an option too long for that, each label sits above its field.
- What to do with no creature targeted: the reaction prompt's stacked buttons.

### Bastion Map
- A grid of squares in the facilities' colours; another member's squares are hatched. The square with the keyboard's focus
  has a 2px Ink ring inside a Vellum edge, because Focus Brass doesn't stand out on every facility's colour.

### Chat Resolution Card
- A Parchment Light card with 4px corners: a 32px icon and the title, then one line per target.
- **Outcome badges:** bold text with a 3px radius. A success has a Moss border and an 18% Moss fill; a failure is
  the same in Oxblood. The text stays Ink and names the outcome. Targets are separated by Ink Rule lines.
- Clicking a target underlines its name. Below sits an underlined Verdigris "inspect" link that opens the Rules
  Inspector. The active GM's newest card has a second link of the same kind, "take back"; once used, a bold line on the
  card says so and lists what to check by hand.

### Action Bar (signature)
- A translucent HUD Ink panel, 6px corners, above the hotbar. It shows the creature, its Hit Points (its death
  saves too at 0) and its condition icons, then the counters, then action groups labelled in HUD Faded text.
- **Counters:** what each turn gives (Action, Bonus Action, Reaction, Movement) leads on a row of its own, in bold HUD
  Parchment. What lasts the day sits below it in HUD Faded: the spell slots as one entry with a count per level, then the pools.
  Up to four uses are 7px marks, filled for left and hollow for spent: a circle for the Action, a triangle for the Bonus Action, a
  diamond for the Reaction, squares for the rest. Movement keeps its number beside a 40px bar. Pressing a counter shows only what
  spends it: Lantern Gold, underlined, with a border. One the pointed-at Action lacks has a dashed border. In high contrast
  (forced colours) only a marked counter has a border, the movement bar uses the system's colours, and icons stand on HUD Ink.
- **Cost mark:** a 9px mark on the corner of each action's icon, in the colour and shape of the counter it takes: green circle
  (Action), orange triangle (Bonus Action), violet diamond (Reaction). A ring in HUD Parchment is free. The three colours belong
  to those marks only.
- **Height:** at most 45% of the screen, at any Interface Scale. The action groups scroll; the counters stay.
- **End Turn** ends the first row, with a Lantern Gold border, only while the shown creature has its turn and the user may
  end it: that it is there says whose turn it is. Its question is bold.
- The bar folds to its header and the turn's counters with a 24px chevron button at the header's right (up: folded, down: whole).
- The scrollbars of the bar and the carousel are HUD Faded.
- **Groups** run on like words: a group begins where the last one ends, so no line stays half empty. A line never ends with a
  group's name (only a vehicle's or companion's own, which can be long), and a spell keeps its slot buttons beside it.
- Common actions are icons only, named in their tooltips, so each has an icon of its own. A spent resource shows at 50% opacity with a
  strikethrough, dimmed from full HUD Parchment also among the pools. An unaffordable action is at 45% opacity, and its tooltip gives the engine's reason. Clicking or
  tapping it opens that tooltip and spends nothing.
- The bar is centred at `left: 50%`, so it can never be wider than half the viewport. On touch it wraps into more
  rows rather than spreading under the sidebar.
- A toggle for the creature itself (Knock out) follows the turn's counters, tinted Lantern Gold while pressed.
- Spell slot buttons sit beside a spell; a level that can't be used now is dashed and at 45% opacity, and its tooltip says why.
- Weapon actions sit beside their weapon like slot buttons, each a 16px picture named in its tooltip. Their uses have no counter: a used one is
  dashed and dimmed.
- Odds chips are small dark badges.
- A reaction setting whose feature has no button is that feature's 20px picture beside the policy icon, among the Reactions.
- Each reaction policy has its own icon. "Always" is tinted Lantern Gold, and "never" is dimmed.

### Combat Carousel (signature)
- A translucent HUD Ink strip at top centre. Each turn is a 56px tile with a portrait, a truncated name, a 4px health
  bar and condition icons.
- **Active turn:** a 2px Lantern Gold border with a 15% gold fill. A defeated creature is at 40% opacity. A
  concealed creature is at 60% and italic.
- **Has acted this round:** its portrait is gray and at 55%, with a check on the corner. Its name, health and conditions stay clear.
- **One side together:** a faint 1px frame on the tiles' own edge, which takes no room. With shared turns on it is clearer and stands 5px out, as
  it then says who may trade places.
- **Names:** a long name is cut before the mark at its end that tells it from others of its kind: "Gobl… (2)".
  First words shared with another creature's name give way to the rest: Goblin Warrior and Goblin Archer read "Warrior" and "Archer".
- The focus outline sits inside the tile, apart from the active turn's border, as it does in a landing page portrait.

### Party Frame
- A 160px HUD Ink column under Foundry's Scene navigation. Each creature is one flat button: a 32px portrait, its bold name, a 6px health bar with its
  numbers beside it, then death saves, then 16px icons. It scrolls above the action bar's greatest height.
- **Temporary Hit Points** follow the green in the same bar, in HUD Parchment, and as "+5" in the numbers.
- **Death saves:** a check and a cross, three pips and the count for each.
- **Concentration** is the spell's icon in a Lantern Gold border; a condition has none.
- A creature its owner controls is set in below them. **Party**, in HUD Faded, folds the frame.

### Tooltips
- Wild Path's own (`.wildpath-tip`) are flat HUD Ink with HUD Parchment text, a 1px HUD Faded border and a 4px radius, over the board and a sheet
  alike: no shadow, no blur, no animation of their own. At most 24rem wide; two columns, 48rem, for a creature or an Action with much to tell.
- The name is bold, a line's label HUD Faded, and why something can't be used is bold in the warning colour with an icon.
- "Hold X for more" stands last, small and faded, only when there is more.

## Do's and Don'ts

### Do:
- **Do** take every colour from the `--wp-*` properties in `styles/wildpath.css`, and add a new property there when a
  new role appears.
- **Do** keep Verdigris for links, hover, focus-adjacent states and engine-derived values. Keep Lantern Gold on the
  HUD.
- **Do** show every state in a second form besides colour: a dashed border (unavailable or empty), strikethrough
  (spent), opacity (disabled or defeated), italic (concealed), or text (a tooltip reason).
- **Do** use the 2px Focus Brass outline for keyboard focus on every interactive element (Lantern Gold on the HUD, Ink on the
  Bastion Map's squares).
- **Do** read the interface font from `var(--font-body, sans-serif)`.
- **Do** dim secondary text with Faded Ink, not with opacity, which drops it under 4.5:1.
- **Do** truncate long names with an ellipsis in rows and carousel tiles rather than letting them wrap.
- **Do** give every new control the button's hover and pressed states.

### Don't:
- **Don't** use `box-shadow` for depth or emphasis anywhere. Use tone, borders and fills.
- **Don't** show a state with colour alone, whether it's a hue change on a badge, a row or an icon.
- **Don't** put Lantern Gold on parchment, or Verdigris on the dark HUD as its main accent.
- **Don't** mark a callout or row with a coloured side rule thicker than 1px. Use a full 1px border and a tint.
