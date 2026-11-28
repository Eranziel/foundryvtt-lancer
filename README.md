# Lancer System for FoundryVTT

A Foundry VTT system for the [Lancer RPG](https://massif-press.itch.io/corebook-pdf) by [Massif Press](https://massif-press.itch.io/).

> [!IMPORTANT]
> **This is an unofficial fork that runs Lancer on Foundry VTT v14.** It is not affiliated with, endorsed by or
> supported by the upstream project, [Eranziel/foundryvtt-lancer](https://github.com/Eranziel/foundryvtt-lancer).
> Please don't report problems with this fork to upstream. Open an issue here instead.

## About this fork

### Why it exists

Upstream Lancer supports Foundry v13 only. Its v14 work is still in open draft pull requests, and several community
v14 ports have stalled as separate forks. This fork collects the best of that work into one installable system, and
keeps it working as Foundry v14 updates arrive.

Goals, in order:

1. **A working Lancer on Foundry v14.** Sheets, flows, automation, combat and COMP/CON import should behave as they do
   upstream on v13.
2. **Stay close to upstream.** Keep the changes as small as they can be, so that upstream fixes can be merged in, and
   so that switching back is easy once upstream ships v14.
3. **Agent-friendly helpers (planned).** Small, documented functions for building NPCs from class, template and tier,
   and for assembling encounters. External tools such as MCP servers can then build Lancer content without guessing
   at the data model.

### Status

Early and lightly tested. The system builds, and it targets Foundry v14 only (minimum and verified 14). It has not yet
been played through end to end. Back up your worlds before installing it.

Known gaps:

- Actor and item sheets still use Foundry's older Application framework. That works on v14, but must be migrated
  before Foundry v16 removes it.
- The Foundry type definitions (fvtt-types) have no v14 release, so a few v14 APIs are not type-checked.

### Installing

In Foundry's **Install System** dialog, paste this manifest URL:

```
https://github.com/Maselkov/foundryvtt-lancer/releases/latest/download/system.json
```

The system id is still `lancer`, so existing worlds and Lancer modules keep working. Updates come from this fork's
releases, not from Foundry's package listing. To go back to upstream, uninstall this fork and install Lancer from the
Foundry system browser on a v13 server.

### Where the v14 work comes from

This fork is built on community work, much of it written with AI assistance:

- [binarydesu](https://github.com/binarydesu/foundryvtt-lancer): the core v14 port, covering active effects, chat
  cards, roll modes, the ProseMirror editor and COMP/CON v3 content packs
- [Cassidy Prather](https://github.com/CassidyPrather/foundryvtt-lancer): attack templates as v14 Regions, and a set of
  upstream bug fixes
- [ArkaneXIV](https://github.com/ArkaneXIV/foundryvtt-lancer): combat turn events, context menus and NPC data
  migrations
- [fishsound](https://github.com/fishsound/foundryvtt-lancer): the Help button and combat tracker labels
- jhin, and upstream's [BoltsJ](https://github.com/Eranziel/foundryvtt-lancer/pull/948): early v14 groundwork

### Contributing

Issues and pull requests are welcome here. AI-assisted contributions are accepted, but please say so in the pull
request, and make sure you have tested the change in a v14 world.

Upstream has its own contribution rules, including a strict policy on AI-generated code (see its
[README](https://github.com/Eranziel/foundryvtt-lancer#contributing)). Don't submit this fork's code upstream unless it
meets those rules.

## Attribution and Acknowledgements

This project incorporates several resources and open source software (either in part or in whole). Without these, this project would be much poorer, and might not even exist in the first place. A huge thank you to all those who use their time and skills to enrich the world with their creations!

- [Comp/Con](https://compcon.app), the incredible companion app for Lancer, created by beeftime and ari. ([Github](https://github.com/massif-press/compcon))
- Comp/Con icons, created by megane.
- Icons from the Lancer community, Font Awesome, and Game-icons.net - see [Icon Attributions](public/assets/icons/_ATTRIBUTION.md).
- [lancer-data](https://github.com/massif-press/lancer-data), a JSON library of Lancer content.
- [Foundry Project Creator](https://gitlab.com/foundry-projects/foundry-pc) by NickEast, without which this project would have taken much longer to find its feet!
- [Material Design Icons](https://materialdesignicons.com/), open source community-led iconography.

Additionally, a huge thank you and shout out to Animu36, Staubz, and Grygon for their help getting the alpha release brought up to speed and out the door!

## Setup and FAQ

Please see [our wiki](https://github.com/Eranziel/foundryvtt-lancer/wiki) for guides and commonly asked questions.

## System Installation

For this fork, see [Installing](#installing) above. The upstream system (Foundry v13) can be found by searching for
Lancer in the Foundry system browser.

## Developer Resources

[Setting up a development environment](https://github.com/Eranziel/foundryvtt-lancer/wiki/Development-Setup)

How to use [Flows](docs/flow_api.md) to modify Lancer system automation.

## Legal

"Lancer for FoundryVTT" is not an official _Lancer_ product; it is a third party work, and is not affiliated with Massif Press. "Lancer for FoundryVTT" is published via the _Lancer_ Third Party License.

_Lancer_ is copyright Massif Press.
