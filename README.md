# Wild Path

An automated Foundry VTT system focused on BG3-style tactical flow, extensible action economy,
and configurable automation foundations.

## Install

In Foundry 14, choose **Install System** and paste this manifest URL:

`https://github.com/PandarenQt/WildPath/releases/latest/download/system.json`

What each version changes is in `CHANGELOG.md`. To make a release: update the changelog and the version and download link in
`system.json`, then push a tag `v<version>`; GitHub Actions tests, packages and publishes it.

## Guide

The player and GM guide is in `docs/guide/` and, in Foundry, the **WildPath Guide** compendium (`npm run build:guide`
then `npm run build:packs` rebuild it from the Markdown).

## SRD 5.2 content

The packs `srd-items` and `srd-creatures` are converted from the 2024 System Reference Document. Each document
records its source and license in `flags.wildpath.source`, and the conversion report is
`docs/content/srd-conversion.md`.

This work includes material from the System Reference Document 5.2 ("SRD 5.2") by Wizards of the Coast LLC, available at
https://www.dndbeyond.com/srd. The SRD 5.2 is licensed under the Creative Commons Attribution 4.0 International License,
available at https://creativecommons.org/licenses/by/4.0/legalcode.

## Developer references

The [Foundry 14.369 local-source reference](docs/development/foundry-v14.369-reference/README.md) catalogs core hooks and system capabilities.
Start with [Using the findings in WildPath](docs/development/foundry-v14.369-reference/WILDPATH-USAGE.md) for existing integration points, adoption recipes, and verification guidance.
