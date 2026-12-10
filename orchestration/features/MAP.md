# Feature Map

How to reach each surface of the desktop app, and which `verify-cli` scenario proves it. A row is grounded in the test ids the renderer actually renders. The command is the proof; this file only says where to look.

The app is a messenger. One main window (`list-shell`) holds the list on the left (`list-window`) and the selected room on the right (`main-room` holding `room-view`) inside `main-shell`. A room can also live in its own window (`room-shell`). Settings is a sheet over the main window. The quick bar, onboarding, the control glow and the control pill are separate windows.

Run from the repo root:

```
node scripts/verify-cli.mjs --list
node scripts/verify-cli.mjs <scenario>          # builds when apps/desktop/out/main/index.js is missing, then uses it
node scripts/verify-cli.mjs <scenario> --build  # rebuilds desktop even when that file exists
```

`verify-cli` launches that build on a fresh vault (`ENGRAM_ENGINE=none`, git and autotidy off, window hidden). It waits until `list-window` is visible in the main window, then calls the scenario's `run(page, { app, paths, expect, roomWindow, log })`. `page` is the main window. `roomWindow(room)` is `apps/desktop/e2e/room-window.mjs`: it opens that room in its own window and returns it. A fresh vault has one bot, the lead, and its room is the one shown in `main-room`. The process prints one JSON line and exits 0 only when `ok` is true. A scenario has 90 seconds. Only one app may run at a time on a machine. A per-item criterion and the desktop verifier run the command without `--build`; the first run in a fresh worktree builds, and later scenarios in that same checkout reuse `apps/desktop/out/main/index.js`.

A new scenario is a file `scripts/verify-scenarios/<name>.mjs` exporting that `run`. It returns `{ ok, evidence }`. Shared steps are in `scripts/verify-scenarios/lib/rooms.mjs` (make a bot, select a row, resize the window, send an app event, hold `chat:send`) and `lib/frame-fixture.mjs` (PNG frames for the work panel). Add its row here in the same change. The Conductor has a verifier add it; an implementer does not (`orchestration/CONDUCTOR.md`).

Some scenario names are older than the messenger. The name stayed and the scenario now proves the surface that took over that job; the Surface column says which.

`scripts/ipc-wire-scan.mjs` counts the scenarios as callers of the preload API. `bot-info-pane` is the only caller of `botUpdate`, and the `settingsSet({ ...settings, theme })` form in `ui-status-line` and `ui-preview-aspect` is the call that lets tests send other settings fields. Removing either makes `pnpm run ipc-scan` fail.

## Windows

| Surface | How to reach it | Scenario | What the scenario asserts |
| --- | --- | --- | --- |
| Main window at launch | Launch | `boot` | `list-shell` and `main-shell`; `list-search`, `list-plus`, `list-me`, `list-settings`; `list-tab-people` selected and `list-tab-chats` not; the first row of `list-section-mine` is current; `main-room` holds a bot `room-view` whose `room-head` names that row, with `bots-thread` and `bots-input` |
| List and room together | Launch at 1100 px wide; click a row; double-click a row; narrow the window under 560 px | `mission` | `list-window`, the `separator` divider and `main-room` sit side by side across the window with the list 260 to 360 px wide; a click swaps the room in place with no room window; a double-click opens that room in its own `room-shell` window (no list in it) and takes it out of `main-room`; closing it empties `roomWindows()`; under 560 px `main-shell` is `data-narrow` and shows the list alone |
| Room window | Double-click or Ctrl/Cmd-click a row, or `roomWindow(room)` | `mission`, `ui-activity-status` | `mission` proves the detach; `ui-activity-status` runs a whole turn inside a `room-shell` window |
| Quick bar | Global shortcut Ctrl/Cmd+Shift+Space, or preload `showQuickBot` → the `#quick` window | `capture` | `quick-capture` and `quick-input`; Escape hides the window. Sending and layout: `apps/desktop/e2e/quick-bot.spec.ts` |
| Onboarding | First launch with no workspace → the `#onboarding` window (`onboarding`, `onboard-step-1` AI sign-in, `onboard-step-2` name) | — | `apps/desktop/e2e/onboarding.spec.ts`; verify-cli always starts with a workspace, so no scenario reaches it |
| Control glow and pill | A bot takes the mouse and keyboard → the `#overlay` and `#overlay-pill` windows | — | `apps/desktop/e2e/computer-control.spec.ts`, `apps/desktop/test/control-pill.test.ts`, `apps/desktop/test/overlay-steady.test.ts` |
| Tray, dock badge, OS notifications | Tray icon; unread total on the dock or taskbar; a finished answer while the window is unfocused | — | Unit only: `apps/desktop/test/tray-glyph.test.ts`, `unread-badge.test.ts`, `task-notify.test.ts`, `notify-states.test.ts`, `away-summary.test.ts` |

## Main window: the list

| Surface | How to reach it | Scenario | What the scenario asserts |
| --- | --- | --- | --- |
| Bot rows | People tab, `list-section-mine`; rows are `list-row-<room>` | `bots` | A fresh vault lists one bot row, the lead, and it is current; two created bots follow it in creation order; every row face is 40 px; clicking a row leaves exactly one current row and swaps `room-head` and `bot-empty` in `main-room`; no room window opens |
| Search, tabs and row lines | `list-search` (Ctrl/Cmd+F focuses it), `list-tab-people`, `list-tab-chats` | `list-filter` | Each row shows the last line and a time; a name query and a last-line query each leave one row with the hit in `<mark>`; a miss shows the empty line; Escape clears and blurs; the chats tab hides the sections and lists only rooms with a conversation in `list-chats`, newest first; Enter in the search opens the first hit in `main-room` |
| "+" menu | `list-plus` → `list-plus-menu` | `palette` | The button is a menu button; Enter opens a `menu` of exactly two items with `list-add-friend` focused; arrow keys move between it and `list-new-bot`; Escape and a press outside close it; no bot is made; Ctrl/Cmd+P opens nothing |
| New bot | `list-plus` → `list-new-bot`, or Ctrl/Cmd+N | `bot-create` | One click makes exactly one bot with no dialog, selects its row, names it in `room-head` and `bot-empty` and focuses `bots-input`; Ctrl/Cmd+N makes exactly one more; no room window opens |
| Add-friend sheet | `list-plus` → `list-add-friend`, or the pill in `list-no-friends` | `palette`, `list-profile` | `add-friend-sheet` is a dialog; `friend-give` is selected first; `friend-take` shows `friend-paste` and a disabled `friend-open`; Escape closes it. The whole exchange between two apps: `apps/desktop/e2e/friend-sheet.spec.ts`, `friend-link.spec.ts` |
| My profile, sections and footer | `list-me` in the footer, the only way in | `list-profile` | No profile block above the search; search, the "mine" section and the footer stack in that order; `list-me` carries the saved name as its title; the section is labelled by its heading; with no friends there is no `list-section-friend` and `list-no-friends` offers add friend; `list-me` opens `my-sheet` with the name, `my-counts` (bots and friends), `my-known` (what the bots keep about the person, newest first, or how it fills) and `my-shared` (each shared item's title, first line and who, read only); nothing on it is editable; Escape and the sheet's close button close it; `apps/desktop/e2e/bot-naming.spec.ts` |
| Bot profile sheet and room head | Click a row's face or right-click the row → `profile-sheet`; the room's `room-head` | `bot-info-pane` | `room-head` names the bot above the thread and the room has no tabs and no friend status; the sheet is a modal dialog with the name, `profile-role` and the last line; on my own bot the name has `bot-rename`, which turns it into `bot-name-field` (Enter or leaving the field saves, Escape keeps the old name, a name another of my bots has shows `bot-name-note` and is not saved); a friend's bot has no rename and nothing else on either sheet is editable; Escape closes it; `profile-chat` closes it and shows that room in `main-room`; a role changed through `botUpdate` shows in the sheet the next time it opens |
| Unread | An answer lands in a room that is not shown → `list-unread` on its row | `note-open` | The badge reads 1 for one new answer and is gone once the room is shown. Counting rules and the dock badge: `apps/desktop/test/unread-badge.test.ts` |
| Notices and first setup | Under the tabs: `unhealthy-banner`, `update-banner`, the `first-setup` bar; toasts | — | `apps/desktop/e2e/room-head.spec.ts`, `toast.spec.ts`; unit `apps/desktop/test/first-setup.test.ts`. `brain` asserts no `connect-banner` |
| Settings sheet | `list-settings` (the gear in the footer) | `settings` | `settings-view` is a modal dialog over the list and the room; five titled sections in order: `settings-theme`, `settings-shortcut`, `settings-ai`, `settings-start-fresh`, `settings-about`; the three theme radios change `html[data-theme]` and the saved setting; three shortcut keys; `settings-version` is a version; `settings-update` and an enabled `settings-reset` are drawn; `sheet-close` and Escape each close it |
| AI sign-in | Settings → `settings-ai`; a `brain:setup` event (what `chat-notice-act` sends) opens Settings | `brain` | The event opens `settings-view`; two provider groups, each with one `brain-<id>-status` status line that has settled, and a `brain-<id>-accounts` toggle that expands; `ai-check-filing` is enabled. Sign-in itself: `apps/desktop/e2e/engine-settings.spec.ts` |
| Start fresh | Settings → `settings-start-fresh` → `settings-reset` | `bot-fresh-start` | A room has no start-over control; the button asks one warning box with two buttons that defaults to cancel; cancelling writes no reset request, keeps the bot and its conversation and re-enables the button. The confirmed reset: `apps/desktop/e2e/app-reset.spec.ts` |
| Korean UI | `settingsSet({ uiLanguage: 'ko' })` and a reload; `UI_KOREAN_REGIONS` limits the regions to `list`, `room`, `sheets`, `settings` | `ui-korean` | Each region has Korean text and no visible text or `aria-label`/`title`/`placeholder`/`alt` with 3+ ASCII letters outside the allowlist, bot names and paths: the list on both tabs, the room with `composer-menu` open, `list-plus-menu`, `add-friend-sheet`, `my-sheet`, `profile-sheet`, `settings-view`; after switching back the list has no Korean |
| Old bot data | A data folder from before the reset (unversioned `bots.json`, 2 scheduled tasks, chats, memory, `_person.json`), launched twice | `bots-reset` | `list-section-mine` lists only the lead with its room in `main-room`; one byte-identical `backups/bots-v1-*` folder; `bot-memory/_person.json` kept; `notices.json` holds one notice with the backup path and 2 stopped schedules; the second launch adds no backup or notice |

## Room

| Surface | How to reach it | Scenario | What the scenario asserts |
| --- | --- | --- | --- |
| Thread | Select a row with a conversation → `bots-thread` in `room-view` | `note-open` | 25 seeded turns draw 12 person bubbles on the right and 13 bot bubbles on the left under one `bubble-speaker` name; markdown is rendered; no `bot-empty`; the thread opens at its foot; scrolling up shows `room-jump`, which returns to the foot and leaves |
| Input | `bots-input` under the thread | `inbox` | The input is editable and sits under the thread inside the window; `bots-input-send` is disabled when empty and enabled with text; no stop button at rest; `bots-input-add` opens `composer-menu` with `composer-add-file` and `composer-add-photo` and Escape returns focus; "@" opens `mention-list` with the other bots, typing narrows it and Enter writes the name. Attachments, the drop target and queued messages: `apps/desktop/e2e/chat-attachments.spec.ts`, `queued-messages.spec.ts` |
| Waiting on an answer | Send through `bots-input` while `chat:send` is held | `ui-status-line` | One `bots-typing` status named after the bot, as the bot's own last turn with one speaker row, aligned with its answers, the same fill as an answer, under the question and clear of the input; the stop button shows; `room-head` keeps only the name; at 1100 and 640 px wide, light and dark |
| Work while answering | A turn with tool steps, in a room window | `ui-activity-status` | Saved tool lines stay hidden and the conversation text stays; `bots-typing` shows while `bot:step` lines arrive and none of them is drawn; `room-head` has no status text; it clears on `chat:done` and after a reload; dots do not animate under reduced motion |
| Work panel | An `agent:frame` or `desktop:preview` for the room's lane, window 1440 px wide | `ui-live-overlay` | A real PNG page frame paints in `work-panel` docked 360 px beside the chat, which gets exactly that much narrower, with no bubble or input covered and the input still usable; an app frame adds tabs; `work-panel-close` leaves `work-chip` and gives the width back, the chip reopens it; another room shows neither; in a narrow room the panel is a `sheet` that does not narrow the chat |
| Work panel frame shape | App frames that are portrait, landscape and very tall, docked and as a sheet | `ui-preview-aspect` | `preview-card-stage` has the frame's ratio, the image fills it, the caption is under it, the stage stays inside the panel and the window and no taller than 640 px or 70% of the window; the very tall frame is narrower than the landscape one; light and dark |
| Work panel with a long thread | 30 turns and a live app frame | `apps/desktop/e2e/live-card-fit.spec.ts`, `work-preview-layout.spec.ts`, `live-card-organic.spec.ts` | The panel never covers a bubble at any scroll position; tabs per app; the stage is never blank while the frame changes shape |
| Empty room | A bot with no conversation → `bot-empty` | `bots`, `bot-create` | The avatar block names the bot |
| Bot names | `list-plus` → `list-new-bot`; `bot-rename` on a bot's `profile-sheet` | — | A new bot's room opens with `bot-name-field` focused in `room-head`; Enter saves the name and focuses `bots-input`; leaving it empty keeps the untitled name, which the first message replaces; every name goes through `cleanName` (one record validator: no control characters, one space between words, at most 40 characters) and a name another of my bots has is refused by `updateBot` and the `team` tool; the new name shows at once in the list, `room-head`, `mention-list` and the card friends see; `packages/core/test/bot-names.test.ts`, `apps/desktop/e2e/bot-naming.spec.ts` |
| Bot avatars | Attach a PNG or JPEG in a bot's room and ask for it as the profile picture, or name a preset colour, by chat | — | `.avatar` in the list row, `room-head`, the bubble run, `bot-empty`, the profile sheets and `mention-list` shows the 128 px picture, the mascot on the preset's tint, or the mascot; a picture that does not decode shows the initial; `apps/desktop/e2e/bot-avatar-ui.spec.ts`, `apps/desktop/test/avatar-image.test.ts` |
| Failed turn | A turn that ends in an error → `bubble-failed` with `bubble-resend` | — | `apps/desktop/test/room-failed.test.ts`, `apps/desktop/e2e/failed-draft.spec.ts` |
| Signed out or offline | `chat-notice` above the input | — | `apps/desktop/test/room-failed.test.ts` |
| Friend room | A friend's bot row → `room-view[data-kind=friend]` with `room-status`, `room-thread`, `friend-empty`, `room-state` | — | `apps/desktop/e2e/friend-sheet.spec.ts`, `friend-link.spec.ts`; needs two apps |
| Shared info | A friend row's face → `profile-sheet` with `profile-can-ask`; a friend's question about an ask-first item → the owner card (`task-approval-*`) in that friend's room | — | Read only: work status, shared titles, bots they see; the card names the friend, the friend's own question and what would go out, with tell / don't tell, plus always tell for an ask-first item; an item changed while the card is open is refused after approval. Unit: `apps/desktop/test/shared-sheets.test.ts`, `friend-context-class.test.ts` |

## What a tool call can put on screen

| Surface | How to reach it | Scenario | What the scenario asserts |
| --- | --- | --- | --- |
| Pages and app screens | Web reading or app work in a turn → the work panel | `ui-live-overlay`, `ui-preview-aspect` | See Room |
| File cards | A turn that builds or moves a file → cards under the answer; text files open in the artifact sheet | — | `apps/desktop/e2e/general-capability.spec.ts`, `artifact.spec.ts` |
| Approval and choice cards | Send, delete, buy, first message to a friend, `ask_owner` → cards in the thread | — | `apps/desktop/e2e/decision-cards.spec.ts`, `tasks.spec.ts`; gates are never driven for real |
| Permission card | A step that needs an OS permission | — | `apps/desktop/e2e/permission-card.spec.ts`: one card names the permission and why, its button opens only that privacy pane, it leaves when the permission is on |
| Computer control | A bot uses the mouse and keyboard → glow, pill, Escape stops | — | `apps/desktop/e2e/computer-control.spec.ts`, `apps/desktop/test/overlay-steady.test.ts` |
| Team, schedule, memory, friend tools | Chat text only; a called-in bot speaks under its own `bubble-speaker` name | — | Unit: `apps/desktop/test/team-runner.test.ts`, `packages/core/test/team-hire-tools.test.ts` |

## Not a verify-cli scenario

These need a live model, a second app, a real screen or a state the fresh vault cannot reach, so they stay in unit tests or Playwright specs:

- Coworker voice (first line, milestone-only progress, result-first answer) — `packages/core/test/agent-voice.test.ts`; the prompt text is asserted, no live model.
- One engine and its model tiers — `apps/desktop/test/one-engine.test.ts`, `apps/desktop/test/model-tiers.test.ts`.
- Embedded browser — Windows-only (`apps/desktop/e2e/native-browser.spec.ts`).
- Desktop tools that would change the real machine (system volume, text insertion and the Enter send gate, wrap-up verdict, settle rhythm) — unit only (`apps/desktop/test/desktop-volume.test.ts`, `desktop-text-insert.test.ts`, `desktop-wrapup.test.ts`, `desktop-settle.test.ts`); never typed into a real app window.
- Stop honesty (stop mark kept after a cut answer, plain row preview) — `apps/desktop/test/stop-honest.test.ts`.
- Rendering files to PDF or PNG and the per-task folder — `apps/desktop/test/general-capability.test.ts`.

## Brief shape

```json
{
  "criteria": [{ "id": "list-filter", "cmd": "node scripts/verify-cli.mjs list-filter", "expect": "exit 0 and JSON ok true" }],
  "scenarios": ["list-filter"]
}
```

`orchestration/lib/loop.mjs` `verifierKindsFor` adds the `desktop` verifier when `scenarios` is non-empty or a criterion command matches `node scripts/verify-cli.mjs <scenario>`. `tests`, `spec` and `break` still run. Integration always runs `boot` plus those names (`integrationScenarios`). The release smoke runs `boot` and `ui-activity-status` (`.github/workflows/smoke.yml`).
