# Openus

[![CI](https://github.com/YunJae00/openus/actions/workflows/ci.yml/badge.svg)](https://github.com/YunJae00/openus/actions/workflows/ci.yml)

**A small team of AI bots you talk to like colleagues, running on your own machine.**

Openus is a desktop messenger where every contact is one of your bots. You give each bot a plain name, ask it for things in chat, and it answers, looks things up, sorts files, writes documents or hands parts of the work to other bots. Your notes, files and memory stay on this computer; the sentences are written by the AI you already subscribe to (Claude or ChatGPT), signed in with your own account.

No Openus account. No Openus subscription.

## What it does

- **One chat per room.** The window shows the list on the left and the open room on the right. A room is one bot's chat, a group room of two to six of your bots, or a friend's bot. Any room can also open in its own window.
- **Chat does everything.** Adding, renaming or removing a bot, handing over work, schedules, preferences and what you share with friends are all done by asking in chat. The list's top row is search with a **+** menu: new bot, new group room, add a friend.
- **Work in the background.** A bot answers at once, keeps the input usable while longer work runs, and posts the result in the same room. A message sent mid-work changes that work; "멈춰" stops it.
- **Bots work side by side.** A bot can split a job between named teammates; they run at the same time and the result comes back as one answer, attributed by name, with sources as links. Bots can also ask each other directly.
- **Group rooms.** Put two to six of your bots in one room. `@name` addresses a bot, `@모두` addresses everyone, and an unaddressed message lets each member decide whether to answer.
- **`@` mentions.** A mention of one of your bots shows as a chip with its face and name in the composer, in your messages and in replies.
- **Friends.** Add a friend with an invite (QR or link) and talk to the bots they let you see. Invite links in chat show as invite cards. A friend's bot answers only from what its owner shared, and asks its owner when it needs to.
- **Schedules and memory.** Recurring asks become schedules you list and cancel by chat. Facts and corrections you give are remembered and applied without announcement.
- **Files and documents.** Bots read, sort and move files you name, and make or edit Word, Excel and PowerPoint files. A made document opens in the work panel beside the chat, which also shows a page a bot is working on; you can take the page over and hand it back.
- **Approvals.** Sending or posting to anyone, deleting your files, purchases and sign-ins always ask first, on a card in the bot's room.
- **Two AI vendors.** Every model call runs on Claude (official Anthropic runtime) or ChatGPT (Codex runtime), whichever you signed in with.
- **Korean and English.** The interface follows the system language: English on an English system, Korean otherwise. Settings holds only theme, shortcuts, AI sign-in, reset and version/update.

The app, installer and tray icon are the app's own blob mark: a violet drop with two white eyes.

## Install

Grab the installer from [Releases](https://github.com/YunJae00/openus/releases). On first run you sign in to the AI you already pay for — Claude or ChatGPT — with your own account, and give your name.

Release builds target **Windows** and **macOS (Apple Silicon and Intel)**. Linux artifacts are not published. Native computer control uses Windows UI Automation or macOS Accessibility. macOS requires Accessibility and Screen Recording permission; live Office automation requires installed, activated Office applications and Automation permission.

The Windows installer is not yet code signed. SmartScreen may warn — **More info → Run anyway**. On managed devices, follow your organization's software installation policy.

### Claude installation

Claude functionality uses the official Anthropic runtime, installed separately by the user; Anthropic's terms apply. The runtime and Agent SDK are **not bundled in Openus's installer**. ChatGPT's Codex runtime remains bundled under Apache-2.0; see [Third-party notices](THIRD_PARTY_NOTICES.md).

1. Choose **Install Claude runtime** during onboarding or in **Settings → AI**.
2. Openus downloads the pinned official packages from the npm registry using the system's Chromium networking stack, verifies package integrity, and installs them in its user-data directory. It does not run package installation scripts or install globally.
3. Choose **Connect Claude** and finish Anthropic's official sign-in flow with your own account. Openus does not read, collect, or proxy your credentials.

If downloading fails, retry or use the **Official installation guide** link for network and platform troubleshooting, then retry installation in Openus. API billing is not silently substituted for subscription access. You can also continue without Claude and connect later.

### Updates

Windows downloads updates in the background and installs them on the next quit. Managed-device installation blocks require your administrator's approval. macOS builds use an ad-hoc signature and notify about updates with a download link; automatic installation requires Developer ID signing.

## Code signing policy

Releases are **not** code signed. Windows may warn on first launch; see Install above.

Signing is planned through the [SignPath Foundation](https://signpath.org/), which issues certificates to open-source projects at no cost. Nothing has been applied for or granted yet; this section will name the certificate once one exists. Until then, verify a download by its SHA-256 — GitHub prints one per asset on the release page.

Since March 2024 a certificate alone does not silence Windows: SmartScreen decides by publisher *reputation*, which accrues from download volume over time. So the first signed builds will still warn.

**Privacy:** AI requests send relevant context to the selected provider. Runtime downloads, release update checks, friend links and browser tasks contact their respective services. Your files, memory and threads stay local; a friend sees only what you share with them by chat.

**Maintainer:** one person — [YunJae00](https://github.com/YunJae00), sole author and release signer-to-be.

## Build from source

Prerequisites: Node **22.23.4+** (the tested version is in `.node-version`) and **pnpm 10.25.0**. Node 22.17 can fail during Playwright test collection; use the pinned version on both platforms.

```bash
pnpm install
pnpm dev            # run the desktop app in dev mode
pnpm run check:quick # cached type/lint checks and tests affected since origin/main
pnpm run check:quick apps/desktop/test/codex-native.test.ts # focus a development loop
pnpm run check      # typecheck + lint + unit tests + hygiene scans
pnpm run test:e2e   # Playwright end-to-end suite
pnpm run dist       # build the installer
```

Quick checks are development feedback, not a release gate. Shared core changes may still affect many tests. Releases require the full check and end-to-end suite. CI runs the full Electron suite across eight isolated shards on each of Windows and macOS; every shard must pass. Local Electron tests remain sequential to avoid competing windows and memory guards.

## Architecture

```
packages/core     the engine: bots, inboxes, jobs, group rooms, friends, tools,
                  memory and vault operations — pure Node, no Electron imports,
                  fully unit-tested
apps/desktop      the Electron shell: windows, IPC, the Claude and Codex
                  runtimes, the work panel, the tray, the UI (React)
```

[docs/spec/ANSWER-SPEC.md](docs/spec/ANSWER-SPEC.md) describes how one answer is made: the single message path, the tools, jobs and teammates, stop and steering, friends and group rooms. [ARCHITECTURE.md](ARCHITECTURE.md) covers the vault and memory model underneath.

## Status

One author, one primary machine. Expect rough edges outside the Windows/macOS + Korean/English path, and please [open an issue](https://github.com/YunJae00/openus/issues) when you find one.

## License

[MIT](LICENSE)

### Develop on Mac, release for Windows and Mac

Run `pnpm install --frozen-lockfile`, then `pnpm dev` on either OS. Run
`pnpm run check` and `pnpm run test:e2e` locally before sending changes to CI.
The local tests exercise the current OS; Windows native behavior is tested on
GitHub's Windows runner, including when the changes were written on a Mac.

CI runs type checks, lint, unit tests and Electron E2E on Windows and macOS.
The Windows native fixture and universal macOS native policy checks run separately. A tag-triggered release (or the
Release workflow's explicit tag input) validates that tag on both platforms
before building Windows `.exe` and macOS `.dmg`/`.zip` artifacts. Both builds
must pass the packaged semantic-worker smoke check before publication.
`pnpm dist` builds the current host's installers; it does not emulate Windows
on a Mac. Windows installers are built on the Windows runner.

For a Mac with Accessibility and Screen Recording permission, run:

```sh
node apps/desktop/scripts/build-desktop.mjs
node apps/desktop/scripts/test-office-macos.mjs
```

The native fixture controls only its own test window. Office integration reports
an explicit skip when an app is missing or its baseline document cannot be
created and saved (for example, Office is not activated). Once the baseline
succeeds, backend errors fail the test. Skips do not establish Office compatibility.
Hosted macOS CI checks the universal native binary and its input policy; the
interactive fixture needs an authorized graphical session.
