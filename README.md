# Wild Path

A game system for Foundry Virtual Tabletop 14 that plays the 2024 fifth-edition rules, with the flow of Baldur's Gate 3.
You click an Action and the system resolves it.

- **What runs by itself**: targets and areas, attack rolls and saves, damage and healing, conditions, concentration, costs
  and spell slots, reactions and Opportunity Attacks, cover, movement, death saves, rests and level-up.
- **Which rules**: 2024. A setting changes conditions and the rules around them to 2014's. Some of Baldur's Gate 3's own
  rules are settings too, off by default.
- **What comes with it**: the System Reference Document 5.2. Its classes, species, backgrounds, feats, spells, equipment,
  magic items and creatures are ready to play. A GM can convert the dnd5e book modules they own for their own table.
- **What stays by hand**: what needs a GM's judgment, such as an illusion or a wish. `docs/content/srd-conversion.md` lists
  for every spell, item and creature what is not automated.
- **Dice**: digital, or real ones whose results you type in.
- **Homebrew**: a builder makes spells, items and monsters that the system runs, without code.

Wild Path calls the six abilities Might, Agility, Fortitude, Intellect, Wits and Presence. They are Strength, Dexterity,
Constitution, Intelligence, Wisdom and Charisma, in that order.

## Install

In Foundry 14, choose **Install System** and paste this manifest URL:

`https://github.com/PandarenQt/WildPath/releases/latest/download/system.json`

Make a world with it and start it as the GM: a chat card shows the first steps.

What each version changes is in `CHANGELOG.md`. To make a release: update the changelog and the version and download link in
`system.json`, then push a tag `v<version>`; GitHub Actions tests, packages and publishes it.

## Guide

The player and GM guide is in `docs/guide/` and, in Foundry, the **Wild Path Guide** compendium (`npm run build:guide`
then `npm run build:packs` rebuild it from the Markdown).

## Report a problem

On the [issues page](https://github.com/PandarenQt/WildPath/issues). Say what you did and what happened, the Wild Path and
Foundry versions, which modules are on, and any red text in the browser's console (F12).

## Licences

The code is under the MIT License (`LICENSE`). `NOTICE` lists what is not: the SRD 5.2 content, the data converted from the
dnd5e system, and the fonts.

## SRD 5.2 content

The packs `srd-items`, `srd-classes`, `srd-creatures` and `srd-tables` are converted and adapted from the 2024 System
Reference Document: its rules were turned into data the system runs. Each document
records its source and license in `flags.wildpath.source`, and the conversion report is
`docs/content/srd-conversion.md`.

This work includes material from the System Reference Document 5.2 ("SRD 5.2") by Wizards of the Coast LLC, available at
https://www.dndbeyond.com/srd. The SRD 5.2 is licensed under the Creative Commons Attribution 4.0 International License,
available at https://creativecommons.org/licenses/by/4.0/legalcode.

## Developer references

The [Foundry 14.369 local-source reference](docs/development/foundry-v14.369-reference/README.md) catalogs core hooks and system capabilities.
Start with [Using the findings in Wild Path](docs/development/foundry-v14.369-reference/WILDPATH-USAGE.md) for existing integration points, adoption recipes, and verification guidance.
