# Recolo

**Learned by heart. Written in Blood.**

Recolo is an Anki-style flashcard app written in the [Blood](https://github.com/anomalyco/blood) programming language. It schedules reviews with FSRS-7, imports and exports Anki decks, and keeps your study library on your own device.

[Website](https://recolo.wiki/) · [Getting started](https://recolo.wiki/guide/) · [Download for Mac](https://github.com/veritaswiki/recolo/releases/tag/v0.5.3) · [Developer documentation](https://recolo.wiki/developers/) · [简体中文](README.zh-CN.md)

![Recolo deck overview in English, with a synthetic study library](site/public/assets/decks-en.webp)

*Local Web source preview with synthetic study data. The published v0.5.3 Mac app looks different. The app supports English and Simplified Chinese.*

Recolo is an independent project, not affiliated with or endorsed by Anki. Anki is a trademark of its respective owner.

## Get Recolo

### macOS — v0.5.3 published release

For Apple Silicon Macs running macOS 15 or later.

1. Download the [DMG](https://github.com/veritaswiki/recolo/releases/download/v0.5.3/Recolo-0.5.3-arm64.dmg) and [matching checksum](https://github.com/veritaswiki/recolo/releases/download/v0.5.3/Recolo-0.5.3-arm64.dmg.sha256).
2. Verify in the same download directory: `shasum -a 256 -c Recolo-0.5.3-arm64.dmg.sha256`. It should report `OK`.
3. Quit the old version, back up your library, open the DMG and drag Recolo into Applications. Open it from Applications.

**v0.5.3 is not Apple-notarized.** If macOS blocks it, verify the source and checksum, then follow the app-specific **Open Anyway** steps in the [installation guide](https://recolo.wiki/guide/#mac). Do not disable Gatekeeper. Automatic checks for the latest stable version are optional; installation and restart require confirmation. See [Mac updates](docs/MAC-UPDATES.md).

### Linux desktop and local Web

These are source builds, not downloadable installers in the current v0.5.3 release. Follow the [Linux guide](https://recolo.wiki/guide/#linux) or [local Web guide](https://recolo.wiki/guide/#web). The Web gateway runs on your own computer; it must not be exposed to the LAN or public internet.

For an owner-only private Codex Sites deployment with a separate cloud library distinct from your local data, see [private cloud documentation](docs/CLOUD.md).

## Start studying

1. **Create or import a deck.** Use a subject name, nested decks with `::`, or an Anki `.apkg` import.
2. **Make a card.** Create a note, fill in the front and back, select the correct deck and save.
3. **Review what is due.** Recall the answer, press Space to reveal it, then rate Again, Hard, Good or Easy (1–4). Undo an accidental rating.
4. **Return each day.** Check due counts and daily limits, and preserve a separate complete backup of your study library.

New libraries default to Simplified Chinese. Switch to English under **设置 → 外观与语言**, or search `English` in the command palette. Study data stays local; full backups are not encrypted.

[Study workspace and keyboard shortcuts](docs/STUDY-WORKSPACE.md) · [Back up and restore](https://recolo.wiki/guide/#backup) · [Local Web guide](docs/WEB.md)

## What's available

Recolo's existing desktop workspace handles decks, notes, review and browsing. The **0.5.4 source candidate** adds statistics such as review trends, activity calendars and card history. The **local Web entry is a source preview**, not part of the published v0.5.3 installer.

[See project status, actual verification and technical documentation](https://recolo.wiki/developers/) · [Source development and build instructions](docs/DEVELOPMENT.md) · [Project status](docs/PROJECT-STATUS.md)

The project is licensed under the [MIT License](LICENSE).
