# Task turn states

One task turn after the final-delivery cut: the first draft is delivered as soon as the model writes it, and the task may then run hidden follow-up turns (re-check, readback, continuation). This table is every phase crossed with every event, and what must hold. `apps/desktop/test/task-turn-states.test.ts` walks every row by id.

## Owners

- **Stop line:** written only by `stopper` (`apps/desktop/src/main/turn-stop.ts`). It decides from one value taken when the stop arrives: was work live in the room (a running chat turn or a queued/running/waiting task)? It stops the work, waits for the running turn to end, then stores and shows one stop line. A second stop while the first is still running joins the first. No turn code writes a stop line.
- **Failure line (sign-in, usage):** a turn the person sees (`turn.quiet` unset) writes its own line in `handleChatSend` and reports `errored` or `asked`; the task adds nothing. A hidden turn (`turn.quiet`) writes nothing and throws or returns an empty outcome; the task runner alone decides, from whether an answer was already delivered: keep it and end `done`, or, for a usage limit or sign-in, show and store one line through `closeTask` and end `failed`. Any other failure or an empty reply is tried once more; a second one stores one failed row (error and its kind) unless the turn stored its own, and ends `failed`.

## Table

Phases: **first** = the person's own turn before any answer; **booked** = answer delivered, post-answer bookkeeping still running in the same turn; **between** = task live, no turn running (waiting); **hidden-before** = hidden turn, no answer delivered yet; **hidden-after** = hidden turn after the answer was delivered (re-check before its model call or during it).

"Stored" is the bot transcript after the room reloads.

| id | phase | event | person sees | stored | task |
|---|---|---|---|---|---|
| S1 | first, before model call | stop | one stop line | ask, stop word, stop line | stopped |
| S2 | first, model call | stop | one stop line | ask, stop word, stop line | stopped |
| S3 | booked | stop | answer, then one stop line | ask, answer, stop word, stop line | stopped |
| S4 | between | stop | one stop line | ask, question, stop word, stop line | stopped |
| S5 | hidden-after, running | stop | answer, then one stop line | ask, answer, stop word, stop line | stopped |
| S6 | any | stop twice at once (message + button) | one stop line | one stop line | stopped |
| S7 | nothing live | stop | nothing | nothing added | unchanged |
| S8 | first, English thread | stop button, no words | `Stopped.` | ask, `Stopped.` | stopped |
| S9 | own part hired, not started | stop, also one that meets `build()` halfway | one stop line | ask, first line if written, stop line | stopped; the part released, ended stopped, never started |
| S10 | own part working | stop | one stop line | ask, first line, stop line | stopped; the part released, ended stopped |
| S11 | own part waiting on its card | stop | the card closed, one stop line | ask, first line, closed card, stop line | stopped; the part released, ended stopped |
| S12 | result step of an own part | stop | one stop line | ask, first line, stop line | stopped; the part released, no result written |
| F1 | hidden-after | usage limit | answer only | ask, answer | done, result = answer |
| F2 | hidden-after | signed out / engine unavailable | answer only | ask, answer | done, result = answer |
| F3 | hidden-after | thrown error (also desktop unavailable) | answer only | ask, answer | done, result = answer |
| F4 | hidden-after | empty reply | answer only | ask, answer | done, result = answer |
| F5 | hidden-before | usage limit | one usage line | ask, usage line | failed |
| F6 | hidden-before | signed out / engine unavailable | one sign-in line | ask, sign-in line | failed |
| F7 | hidden-before | thrown error, again after one more try | one failed row | ask, failed row | failed |
| F8 | hidden-before | empty reply, again after one more try | one failed row | ask, failed row | failed |
| F9 | first | any failure, again after one more try | the turn's own one line | ask, that line | failed; the task adds no line |
| P1 | group member, message named nobody | passes | nothing | nothing | done; the inbox item done, no row |

## Own parts

`build()` hands the bot's own heavy work (a file, a document, code, an app on this computer) to a part of its own in the job of the turn, the same machinery `assign` uses. The lead step ends at once and the bot's slot is free; the part runs in the background on the build menu and its result comes back through the result step. `apps/desktop/test/own-part.test.ts` walks every row by id.

| id | from | event | to | side effect |
|---|---|---|---|---|
| O1 | — | `build()` accepted | hired | job created or joined; the lead step ends; the task waits on the part |
| O2 | — | `build()` refused by the job limits | — | a tool fact with the reason; nothing starts |
| O3 | hired | no other own part of this bot is working | working | its steps show on the room's live line |
| O4 | hired | another own part of this bot is working | hired | it waits and starts when that one ends, in order |
| O5 | working | a message from the person | working | the message runs as its own lead step at once; the part goes on |
| O6 | working | final text | done | result = its text and file cards; one result step is owed |
| O7 | hired / working | stop | released | nothing marked failed; one stop line |
| O8 | working | a tool or a command needs the person's approval | working | the card is the part's own, shown in the bot's 1:1 room even after the lead step ended; when the work was started in a group room, that room shows the line that the bot is waiting; approved or declined, the part goes on with the answer |
| O9 | working with a card open | stop | released | the card closes as ended first; the ask gets no approval; nothing marked failed |
| O10 | working | restart, first quit during its work | hired | one more attempt counted; it starts again however late the app comes back, with the person's words, a line to continue and the files it had saved; one result |
| O11 | working | restart, a second attempt already used | failed | not started again; one result step says in one sentence that it was not finished and carries the files it had saved; no error row, the task ends |
| O12 | hired | restart | hired | no attempt counted; it starts from the person's words |

## Interim lines

An interim line is the model's own text before a tool call. The host shows it and stores it as written, the same live, after reload and on any page of the transcript. The host does not check its language. Base hid an English interim line in a Korean thread twice: in main before storage and in the renderer while live. Cut 10 removes that language drop (plan cut 10, brief "the language drop of interim text"; ANSWER-SPEC §5 "the host never deletes a sentence", §8 voice rules "are not enforced by host checks"). Both halves go, so live and reload cannot disagree. Korean interim lines come from the prompt rule "In a Korean thread every line is Korean". An English interim line in a Korean room is a prompt defect to fix in the prompt, not in the host.

## Inbox items

Every bot has one inbox, a durable queue in front of its one run slot (ANSWER-SPEC §2 step 5, plan EO-67 §5.11). An item is one thing the bot will run: a message of the person (`user`), a reply it is waiting for or a result step it owes (`bot_reply`), another bot's request (`bot`), or a schedule that came due (`scheduled`).

### Owners

- **Order:** one function picks what a bot runs next: `user`, then `bot_reply`, then `bot`, then `scheduled`; inside a kind by `createdAt`, then `id`. A group-round item is held while the speaker before it is still open. Nothing else picks or starts an item: a result step, a restart continuation, an answered card, a group round, a schedule and the quick bar all wait in this queue.
- **One run:** an item is claimed by at most one run, and a bot has at most one claimed item. Open states are `queued`, `claimed` and `waiting`; closed states are `done`, `failed` and `dropped`.
- **Never lost:** an item is written before its sender is told it was taken. A message to a busy bot is queued, never refused. A file that cannot be parsed is never written over: every kind of item (`user`, `bot_reply`, `bot`, `scheduled`) is recovered from it, with no limit on how old the item is.
- **One run per occurrence:** a schedule that came due is marked as taken when its item enters the inbox, not when it starts. An item recovered after an unreadable file therefore runs once, and the next scheduler tick does not queue the same occurrence again.

### Table

| From | Event | To | Side effect |
|---|---|---|---|
| — | accepted into the inbox | queued | the room record for a `bot` or `user` item; the list and the room are told the inbox changed |
| — | accepted with no reply expected | done | the room record only; the receiver never starts |
| queued | claimed as the bot's next item | claimed | one more attempt counted; the claim time stored |
| — | sent from a job that has already ended | — | refused where the item is written: no item, no room record; the receiver never starts |
| queued | stop of its root job or its room | dropped | the marker reads stopped |
| queued | the next launch finds its job stopped | dropped | the same as a stop |
| queued | read by the running step (kind `user`) | done | — |
| claimed | the task ended with a result | done | a reply to the sender when one is expected |
| claimed | the task failed or was stopped | failed / dropped | a reply with that state |
| claimed | restart, attempts below 2 | queued | — |
| claimed | restart, attempts at 2 | failed | a reply saying it failed |
| claimed | the turn ends waiting for the person | waiting | the bot's slot is free; attempts back to 0; the item keeps its task |
| waiting | the person answers the card | queued | same kind and same `createdAt`, so the same place in the queue; the next item is picked |
| waiting | the person types an answer (a new `user` item takes the task over) | done | — |
| queued (group-round item) | not started within 2 s of being startable | queued, passed | the next speaker's hold lifts |
| any open | the file cannot be parsed | rebuilt, for every kind and however old: `user` from its stored turn, `bot_reply` from the jobs, `bot` and `scheduled` from the record kept beside the inbox; else unresolved | the bad bytes are kept beside the file; the unresolved caption shows under the message |
