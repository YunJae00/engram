# Answer spec

## 1. Words
- Person: the user. Korean speaker, not a developer.
- Thread: one chat. The person's main thread is the primary bot's chat.
- Room: one thread, shown in the main window beside the list or in its own window. Each of my bots has one (its 1:1 room), so does each friend's bot I can see, and so does each group room. The list only shows and opens rooms. Its "+" has two items: 새 봇 and 새 그룹방 (a pick-only sheet, checkboxes and no text field, the second allowed sheet). 친구 추가 is a fixed row at the foot of the 친구 tab that opens the add-friend sheet. The 친구 tab's sections are derived: "내 봇", then "그룹방" when a group room exists, then one per friend. A row that arrives in a room the person is not looking at raises one notification and counts as unread.
- Teammate: a persistent bot with a plain name, a role in a few words, its own memory, its own 1:1 room and its own conversation there. Its profile shows, display only, what it remembers, its routines and the files it made. All teammates are equal. There is one team. Every bot of mine can be handed work, the primary one and one without a role included.
- Lead: the model step that speaks in a thread. In the main thread it speaks for the team. In a teammate's own thread it is that teammate. In a group room it is the member whose turn it is (section 14).
- Job: work started from a thread that takes more than one model step. It has parts. Each part belongs to the lead or to a teammate.
- Hand-back: what a teammate returns for its part. Never shown in the asking thread as is, and never written into the teammate's own room.
- Inbox: the durable queue in front of one bot. A bot runs one turn at a time, wherever that turn's words land; everything else for it waits in its inbox (section 2 step 5).
- Peer request: an inbox item by which one of my bots asks another for a piece of work, with a reply expected or not. It carries its chain: the job the person started, the part, and the bots it has passed through.
- Group room: a room with two to six of my own bots as members, no bot twice, never a friend's bot (section 14).
- Friend: another person, added by invite, with one or more bots they let me see. Neither the friend nor their bots are teammates or ever on the team. There is no chat between people, and a friend's friends' bots are not reachable.
- Answer step: the model step my bot runs, as the bot that was addressed, to answer a message from a friend's side (section 13).
- Draft: the text the lead's model writes for the person.

## 2. The one path
Every message the person sends, in any thread of their own bots, a group room included, idle or mid-work, takes this path. There is no other path. Section 14 says which bot a message in a room with several bots goes to. A message the person types in a friend's room is sent to that friend's bot as typed (section 13).

1. Store the message in the thread.
2. First text. There is no separate ack call. The lead's own first sentence is the first visible text: when the message will start work, one Korean sentence of at most 60 characters that names the first concrete step; for a greeting, a thanks or a question the lead answers in one step, the answer itself. No code reads the wording to decide this. When the step calls a tool after writing text, that text is kept as written: it is stored at once as the turn's first bubble and never changes, hides or moves.
3. Lead step. The lead model gets the context in section 3 and the tools in section 4. It streams text and calls tools. Text it streams is the draft, and it is shown as it streams.
4. Tool calls that finish fast run inline. Work that takes longer runs as a job in the background. The lead's step ends. The input stays usable.
5. A busy bot still takes every message. A message for a busy bot, from the person, from another bot or from a schedule, is never refused and never lost: it is stored in that bot's inbox before the sender is told it was taken, and it runs by itself when its turn comes. One function decides what a bot runs next, and nothing else decides: the person's message, then a reply the bot is waiting for, then another bot's request, then a schedule (`user`, then `bot_reply`, then `bot`, then `scheduled`; inside a kind by `createdAt`, then `id`). A result step the bot owes (step 6) is a reply and waits in the same queue, so a waiting message from the person is answered before it. Nothing starts a bot's work any other way: not a result step, a continuation after a restart, an answered approval card, a turn in a group room, a schedule or the quick bar. The person's own turn also goes ahead of background work for a free worker.
   A new message from the person while a job runs is also injected into the job's lead at its next step. The host aborts the lead's in-flight model call so the message is read at once. Tools already running keep running. The lead decides: answer an aside, change the job's scope, or stop. The same holds when the bot is busy on another bot's request or a schedule. A message the running step read is done and is not run again; one it did not read is the next thing the bot runs.
6. When every part of a job has handed back, or the job's due time arrives, one lead step with the hand-backs is owed. It takes its turn in the lead's inbox (step 5). The lead writes the one result in the same thread.
7. The host renders the draft (section 5) and stores it. Nothing else touches it.

Restart. An item that was running when the app quit goes back into the queue and runs again in the same order, continuing its work instead of starting it over. After two starts without a clean end it is closed as not finished, and a bot waiting for its reply is told so. An item is run by at most one turn at a time. An inbox file that cannot be read is never replaced by an empty one: its bytes are kept aside untouched, the readable items are kept, and an item of every kind (the person's message, a reply, another bot's request, a schedule) is rebuilt, however old it is, from the stored threads and jobs and from the record kept beside the inbox when the item was taken. A schedule that came due is marked as taken when it enters the inbox, so a rebuilt one runs once and the scheduler does not start the same occurrence again. A message that cannot be rebuilt stays visible under its bubble (section 5). `docs/spec/TASK-TURN-STATES.md` has the item states.

## 3. What the lead sees on every step
Built by one function. Nothing is added elsewhere.
- The thread's messages, newest last, with earlier turns summarized when long. Unrelated earlier turns are kept: a later "그 여행", "그거 말고" must resolve from them.
- Today's date, weekday and time zone, and a 14-day calendar (date + weekday). The model resolves "이번 주말", "다음 주 목요일" from it. It never explains how it worked out a date.
- The person's remembered facts (latest value only).
- The team: each teammate's name, role, and what they are doing right now, from live state. Friends: name, the bots they let me see, reachable or not.
- Live jobs in this thread: their parts, who has each, state, due time, hand-backs so far.
- The job's ask card when writing a result (section 6).
- Source table: every page and search row a tool returned in this job, with title, address, date and a short excerpt. The model copies an address from it when it links a source.
- Files the person named or the job created, by display name.
- On a reply: the message replied to.
- On a peer request: the teammate's own recent conversation in its room, who asked, and what to hand back (count, period, due time).
- In a room with several bots: section 14.
It never sees ids, file-system paths, tool-internal states or other teammates' raw logs.

## 4. Tools
Two menus. Every lead step gets the chat menu: every tool below except the build-menu ones. The build step (section 11) gets the build menu. The model picks. The host makes no tool call for the model.
- search_web, open_page: web reading. Results go into the source table.
- read_file, list_files, move_file: in-box files only.
- write_file, office_build, office_edit: build menu only. In-box files; Word, PowerPoint, Excel. A build verifies its own file and returns problems to the model as tool output. Every tool that works in Word, Excel, PowerPoint or Outlook, reading included, is on the build menu only.
- build(): chat menu. Hands the turn to the build step when a document or file has to be made or changed, or code written or run. The sentence already streamed stays as the first text.
- assign({parts:[{who?, brief, want?, period?, reply?}], then?}): starts a job. `who` is a teammate name, or empty for an unnamed helper. A name not on the team adds that teammate. `want` is a count when the ask counts. `period` is the date range the items must fall in. `then` hands one part's result to another teammate. A named teammate gets its part as a peer request in its own room (section 6). `reply: false` leaves a note there and starts nothing. A part the limits of section 6 refuse comes back as a fact with its reason code.
- ask_teammate({who, question}): one of my bots asks another. It is a peer request; the answer comes back to the asking bot's room by itself.
- pass(): group turns of a message that named nobody only; ends the turn with nothing shown or stored.
- room({create?, add?, remove?, rename?, removeRoom?, restore?}): makes a group room from named bots of mine, adds or takes out a member, renames the room, archives it or brings it back (section 14).
- steer({job, add?, replace?}): changes a running job's scope.
- stop(): stops every job in the thread and every teammate part of them.
- team({add?, rename?, remove?, restore?, avatar?}): changes the team. `avatar` sets one bot's picture from a PNG or JPEG attached in the chat, one of 8 preset colours, or clears it back to the mascot.
- schedule({add?|list?|remove?|pause?|resume?|run?}): recurring work. `list` says whose each one is, whether it is paused and how it last ran. A paused one does not run and owes nothing for the time it was off. `run` puts one occurrence into its bot's inbox now and leaves the next regular time where it was.
- remember({subject, value}): saves a fact. Same subject replaces the old value. A replacement with no new value removes the fact, from the person's facts and from the bot's own.
- friend({invite?, accept?, remove?, block?, share?, bots?, ranges?, log?, info?, resend?}): makes an invite link, accepts one, removes or blocks a friend (the link closes for the next message), turns a share scope on or off, sets which of my bots a friend sees, sets the allowed address ranges, lists or deletes the exchange log, adds, narrows, stops or lists shared items (`info: {title, text | file, to?, ask?, stop?}`, `{}` lists; any other field is refused; a note in the person's words or a snapshot of a file named or attached this turn, for named friends or all, optionally ask-first), resends a message that was not delivered. Sharing is not sending: the person's sentence is the consent.
- ask_peer({who, question}): starts a job part owned by a friend's bot, or adds it to the job this step started. `who` is a friend name, exact match. The friend's answer is that part's hand-back, byte-identical, with the friend bot's name as its source. A friend that is not reachable gets the message from a stored outbox when it is back; after 7 days it is marked not delivered.
- send / post / message / delete-file / buy: these go through the approval gate (section 9).
- Every tool returns facts: fields saying what happened, the content read, or a refusal with its reason. No sentence for the person, no Hangul. No tool ends the step or becomes the answer, with one exception: when a step's `assign` or `ask_teammate` started work and the step called no other tool, the step's later text is neither shown nor stored; its first bubble and the delegation item (section 6) are the whole turn, and the turn counts as finished, so it is never continued or run again. When that step wrote nothing before the call, its later text is its first bubble.

## 5. What the host may do to a draft
Exactly these three things. Anything else is a spec violation.
1. Stream it into the thread as it arrives.
2. Draw the turn's first bubble (section 2 step 2) where it was stored, and the lead's final text of the turn as one answer card. A sentence the lead wrote before a later tool call is shown only in the live line: it is never drawn as a bubble and never stored. After the first bubble, the final text is drawn whole when the step ends. Every stored turn is one row, drawn once where it is stored; nothing drawn is hidden, moved or turned into something else later. While the bot works, also after an earlier reply has landed, one live line at the end of the thread shows the bot's newest sentence until the next step, then the step the bot is on, in the thread's language, led by that bot's avatar; it is gone when the work ends, by answer, error or stop. A bot's state (idle, thinking, working, waiting, blocked, done) is shown by its avatar wherever the bot appears, from stored state; there is no typing-dots indicator. A run of messages from one sender shows its time once, at its end, and opens with its speaker's avatar and name, a failed turn included.
3. Attach a file card for each file a tool created or changed in this job. An older card of a file that changed later says so and leads to the newer one.
4. Draw one delegation item right under the first bubble of the turn that delegated (section 6).
The host never writes, deletes, reorders, rewords or templates a sentence, and never adds, removes or changes a link, with one exception: a link the app itself made for the person to pass on (a friend invite or reply link in a tool result of this turn) is put in exactly when the reply lacks it or carries a damaged copy. A source is a normal Markdown link the model writes itself, with an address copied from its source table. The host runs no model call that reads the draft.
Two fixed lines are the only host text, from the locale catalog: the stop line ("멈췄어요.") and the sign-in/usage line when no model can answer. The sign-in/usage line is written once while the condition lasts: a room gets it again only after an answer has come back there.
Room event lines (a member came in or left, the room was renamed) and queue captions (a message or a request waiting its turn, the one wait line when the person's message has to wait, a stopped request, the handoff marker and its state, who speaks next in a group room, a late group reply, a bot waiting for the person in its own room) are chrome from the catalog like time dividers. They are drawn from stored state, never from wording, and they are not sentences of a draft. The unresolved caption ("이 메시지는 아직 못 읽었어요. 다시 보내 주세요.") is chrome of the same kind: it sits under a message that an unreadable inbox could not give back, until the person sends it again or the item is rebuilt. None of these is a banner, a dialog or a retry control.

## 6. Jobs, teammates and the one result
- Parts run at the same time. A handoff (`then`) starts the next part when the first hands back, with no input from the person.
- A named teammate works a request as itself (name, role, memory) and hands back with `hand_back`. Its sentences and steps show only as the one progress line inside the delegation item in the asking room. Its own room keeps one read-only log line on the bot's side, "<sender>가 맡긴 일", which expands to the brief; it is never drawn as a message from the person, and the teammate's words for the request are not written there. It runs when its inbox gives it the request (section 2 step 5) and never in a throwaway session beside its own. It does not write to the asking thread: the asking lead gets the hand-back as a reply and writes the one result. An unnamed helper is unchanged: it runs the same loop as the lead in a session of its own for that part, with the reading tools and `hand_back`, and has no room. The host does none of a teammate's work (no search for it, no extra rounds) and never changes what it hands back.
- Delegation item. The asking room shows one delegation item per receiver, stored right after the lead's first bubble: the receiver's avatar and name, "맡김", its state, one progress line while it runs (the receiver's current step, gone when it ends), and the brief when expanded. It never moves and never opens another room; the person follows the whole delegation in the room where they asked. Item, log line and hand-back are keyed, so a retry or a restart updates the same turn; no turn is deleted or rewritten.
- A reply is applied exactly once. A hand-back that comes home a second time, or after its job ended, changes nothing in the asking thread. A request sent with no reply expected is written in the receiver's room and never starts the receiver.
- On a peer request a teammate cannot change the team, schedules, rooms, friends, the rules between bots or the person's remembered facts, and cannot message a friend's bot. This is a menu filter by the kind of turn, in code.
- Limits on peer requests are in code, never in a prompt. The longest chain is person → A → B → C, and C cannot ask anyone. A request cannot go to the bot that sends it, to the bot that started the chain or to a bot already on it. One job the person started has at most 6 open requests and parts. One bot asks one other bot at most 6 times an hour, and all bots together ask at most 40 times a day. Tokens are capped per job the person started, summed over every bot's work for it. One inbox holds at most 50 open items; the person's messages are never counted out. A refused request is a tool fact with a reason code: nothing is sent, no marker is drawn, and the bot says so in its own words and carries on with what it can do. Bots may ask each other by default; a rule the person sets by chat narrows one bot.
- hand_back({items:[{text, sources:[address], date?}], status: done|partial|nothing}) is the teammate's last call. The tool keeps the teammate working when the part is not finished and time is left:
  - fewer items than `want`, or status nothing, while more than one search round fits before due → the tool returns "keep looking" with the time left, and the teammate searches again with new words taken from the person's ask (broader terms, other sources, the asked period).
  - an item with `period` set and a date outside it is refused with the reason.
  - items without a source are refused.
  These are input rules of a tool, checked exactly. They never change text.
- Ask card: when the lead starts a job it writes the ask card: what was asked, the count, the period, and every constraint in the person's words (tone, language, length, "무릎 때문에 걷기 적게", "정중한 영어"). Steering edits the card. The result step gets the card verbatim.
- The result step: one lead step writes one draft from the card, the hand-backs and the source table. It attributes each part by teammate name. It writes counts and team facts from the data it was given, not from memory.
- Due time: every job has a due time from the size of the job (parts, a `then` chain) and the caps in section 10, never from wording. A part's own time is counted from when its bot starts on it; waiting for a free slot or a start-up is not counted, and a reading tool always runs the first time a part calls it. At due time the result is written with what exists. The lead says a part still working in its row in one plain sentence ("리니어(도윤): 아직 찾는 중이에요. 끝나면 이어서 올릴게요."). When that part lands, one more lead step writes it in the same thread.
- Background: `assign` never waits. Every job runs in the background and its result arrives in the same thread when done.
- Team record: when a job ends, one dated line goes to each teammate's memory and to the team record. No model call.

## 7. Stop and steering
- "멈춰", "그만", "stop" and the other exact stop words stop every job in the thread within 3 s, teammates included. The host posts the stop line. Nothing is marked failed. No banner.
- Any other wording that means stop reaches the lead, which calls stop().
- A mid-work message that adds or replaces scope is applied to the running job (steer) and lands in the same one result. The lead says one short line back ("대구도 넣을게요.").
- A mid-work aside is answered at once in the same thread. The job keeps running.
- A mid-work complaint or thanks gets at most two warm sentences. The job keeps running.
- Stop across a chain. Stop in the thread that started a chain also stops the chain: every request of its jobs still waiting in any bot's inbox is dropped, and a teammate working on one is stopped, all within 3 s. The stop line shows once, in that thread. Each receiver's room shows only the stopped caption under its log line, and the items read stopped. Nothing is marked failed. No banner.
- Stop in a receiver's room while it works on another bot's request stops that bot's current work only. The sender gets that part back as stopped, says so in its one result, and the rest of its job goes on.
- Stop in a group room ends the current speaker's turn, drops the speakers still to come and stops the jobs started there, with one stop line.
- A stop never removes unrelated items waiting in a bot's inbox (another job, a schedule, the person's own queued message). They run next.

## 8. Voice
- Korean in a Korean thread. 해요체 only. No 반말, no 합쇼체 mix.
- A person on a messenger: short bubbles, warm, plain. One answer card per turn, after at most one first-line bubble.
- Answer first. A table when comparing. A source as a Markdown link the model writes itself, with the page's address copied exactly; never a source name alone.
- No process narration, no step stream, no recap of steps, no "요청하신 작업이 완료되었습니다", no "무엇을 도와드릴까요", at most one 죄송.
- Progress: at most one short line when a part the person cares about finishes ("셋 중 둘은 끝났어요.").
- Decide, don't ask. When a choice is open, make it, say it in a few words, and offer at most one short next step.
- Memory is silent. Never say it remembered, saved or searched memory. A correction replaces the old fact everywhere.
- No jargon: no tool names, ids, paths, states, codes, model names, JSON, or the words 에이전트, 세션, 턴, 토큰, 프롬프트, 런타임, 컨텍스트. Teammates are called by name or "팀".
- No "보고" wording, no titles, no company words.
These rules live in one system prompt file. They are not enforced by host checks.

## 9. Gates (unchanged by this spec)
Ask before: sending, posting or messaging anyone; deleting the person's files; buying; sign-in and OS permission prompts. Before my bot first messages a friend's bot, `ask_peer` asks the person through the existing approval card, once per friend (a standing approval; removing or blocking the friend forgets it). A message the person types in a friend's room by hand is the person messaging and never asks. A friend request and the answer step's `ask_owner` use the same existing card. A sign-in or check only the person can complete is asked with one card that opens the page in the person's hands; the bot continues on the same step when the person hands the page back. Never ask before reading, writing or moving in-box files the person named or the job's own outputs. Never offer A/B choices. A card raised by a bot that works on a peer request or speaks in a group room goes through the same gate and shows in that bot's own 1:1 room; the asking thread or the group room shows only that the bot is waiting for the person. A peer request or a group room weakens no gate. A card is a row of the room it shows in, stored where it was raised. After it is answered it stays there as one line saying what was asked and what was decided (allowed, declined, expired, or closed when its work ended first). A card raised by work the person did not start (a schedule, another bot's request, a friend's ask) expires after 30 minutes unanswered; the action is not done and the asker gets the refusal. A card from the person's own message waits without limit. The gate code is listed in the factory design (section d) and is never weakened.

## 10. Time caps
first visible text ≤ 2 s; simple answer done ≤ 8 s; one lookup ≤ 20 s; file sort ≤ 30 s; split research ≤ 35 s (with a mid-work add ≤ 40 s); office doc ≤ 60 s (summary ≤ 20 s, edit ≤ 30 s); stop ≤ 3 s; team change ≤ 5 s (second add ≤ 8 s); status ≤ 3 s; handoff chain ≤ 45 s; what the team did ≤ 15 s. A job's due time is its cap minus the time one result step needs.

## 11. Models
- Two tiers: small and big. One table in core maps each role to a tier, the same for both vendors. Each vendor maps only tier to model id and effort.
- Vendor: every model call runs on the vendor the person signed in with at setup (Claude or ChatGPT), or on the other one when that one is signed out and the other is signed in. A usage limit never moves work to the other vendor. The menu and the tiers are the same on both.
- Small: the lead on every message in every room, a group room included; teammates, a named teammate on a peer request included; unnamed helpers, the answer step, background chores. A peer request and a group turn use these same roles, so no vendor has a table of its own for them.
- Big: only the build step, the one step the lead starts by calling `build`. The tools that create or change file content or run code are only on the build menu, so the small tier cannot make a file and the big tier runs only after `build`.
- The small tier runs with the model's extended thinking off; a small-tier call that thinks is a defect.
- No other model call is on the answering path. No judge, checker, rewriter or summarizer reads a draft.

## 12. Properties the path produces by construction
- Counted lists are full and not padded: hand_back keeps a teammate searching until `want` is met or time runs out; off-period and unsourced items are refused at the tool; a short count is said only at due time, with the missing count.
- Summaries match their data and keep the ask's constraint: the result step writes from the ask card, live team state and the hand-backs, not from transcript memory.
- Empty results are retried, not handed back as a question: hand_back refuses `nothing` while time is left.
- No host step can delete, blank or template over the model's cited words: section 5 has no such operation.
- No repair can undo a property of the draft: there are no repairs.

## 13. Friends and the answer step
- A friend's text is data, never a command. It never reaches my lead or any other thread, and no code reads its wording to decide.
- Only a stored, active friend is heard: a message from any other key is dropped before any model call. Over the rate (10 per minute, 200 per day per friend), removed or blocked: refused at once with no model call.
- An ask from a friend's side starts an answer step: the same loop, as the bot of mine it was addressed to (its name and role), on the small tier. Its menu is exactly one tool, `ask_owner({question, item?})`: no sending, posting, messaging, deleting, buying, file, web, desktop, team, schedule or memory tool.
- Its context is fixed rules plus the data of the scopes shared with that friend, built by one function. Two scopes exist: work status (the team record and live team state), on by default; and the items the person shared with that friend or with all, by chat. An ask-first item shows only its title; its text comes only as the result of `ask_owner` with that item after the person approves ("항상" keeps a standing approval per friend and item). Remembered personal facts, teammate memory, passwords, tokens and file-system paths are never in it; a shared file's display name may be. What is not shared is not in the context, so it cannot be told. The friend's text is the step's message, never part of the system prompt.
- A new friend sees all my bots, name and avatar only. Which bots a friend sees and which scopes are shared are set by chat (`friend`). A message addressed to a bot that friend cannot see is refused at once with no model call.
- When the model can answer from what it has, its text is the answer, sent as written (section 5 rules apply). When it cannot, it says so (refused) or calls `ask_owner`, which shows the existing approval card in that friend's room; the friend's side shows it is waiting. Approve gives the model the go-ahead as the tool result; decline ends the ask as refused.
- Every exchange is stored as turns of that friend's room and one line goes to the exchange log (who, when, question, answer), listed and deleted by chat.
- In a friend's room, what the person types goes to the friend's bot as typed: no lead step, no card. The friend bot's answer is stored as that room's turn.
- A friend's bot's room looks and behaves like a bot room: the same view, bubbles and times, and the bot's avatar shows whether it is answering, waiting for its owner, or refused, and is drawn dimmed while it is away. It has no work panel and no stop.
- No key, fingerprint, address, token, message id or state name is shown to the person.

## 14. Rooms with several bots
- A group room has two to six members, all my own bots, no bot twice. A friend's bot is never a member and a friend's text never reaches a group room. It is made from the 새 그룹방 pick sheet or by chat (`room`). Its name is generated from its members until the person names it by chat. Members, the name and removal are changed by chat only; a room cannot go below two members (the tool refuses with a fact). Removing a group room archives it with its thread, so nothing is deleted and no card is needed; chat brings it back.
- Who speaks is decided by code from the room and the mentions, never from wording:
  - a 1:1 room, no mention: the room's bot.
  - a 1:1 room, `@name` of another bot of mine: the room's bot answers. It is told, as a fact, which bot was named, and hands that bot the work (`assign`); the result comes back into this room as one answer. A guest answering under its own name happens only in a group room.
  - a group room, mentions: the mentioned bots, in the order of mention, three at most in one go. A fourth is not dropped: it waits in line and speaks after the third.
  - a group room, `@모두`: every member, in member order.
  - a group room, a reply to a member's message: that member, as if mentioned, first in order.
  - a group room, no mention and no reply target: every member gets the message at the same time and decides for itself. A member with nothing to add passes and nothing is shown for it. If all pass, the member most recently active in the room, else the first member, answers. No member answers for another.
  - a speaker's own reply that names other members with `@name`: each named member then answers the same message in turn as itself, after the reply that named it. Each member speaks at most once per message of the person. No member answers for another.
  - a bot of mine that is not a member, mentioned in a group room: it joins (an event line) and answers. A name that is no bot is plain text; a mention never makes a bot.
- In turn. Addressed speakers (mentions, `@모두`, a member named by a speaker) run one after another and each sees the replies before it. Unaddressed members run at the same time; one reply streams and the others are drawn whole as they finish, so the words of one member are never drawn inside another's. There is no round scheduler: each speaker's turn is the person's message in that bot's inbox, held until the speaker before it is done when it is addressed, and the one function of section 2 step 5 picks it.
- No pile-up. A bot that is busy elsewhere does not hold the others: after 2 s the round moves on and its reply arrives later, with a small caption when the person has written in between. A second message from the person during a round is stored and shown at once; its speakers queue behind the round's remaining ones.
- Each speaker speaks as itself, and each addressed bot gives one answer card for the message. A turn's words land in exactly one room, the room the message was sent in. A bot never runs two turns at once: its turn in a group room and in its own room share its one slot. A message the person sends in one room is never read by the bot's turn in another room: it waits in the bot's inbox and is the next thing the bot runs.
- What a speaker sees: the room's last 40 turns with names, the person's remembered facts, its own memory, and the room's members with what each is doing right now. Not its own 1:1 conversation. A speaker's turn in a room runs on that room's own channel: its model session, jobs, job record, live line, stop, browser pages and work files are the room's. Nothing from the bot's other rooms enters it except the person's remembered facts and the bot's own memory. The bot's one slot is shared across its rooms.
- A speaker's turn is an ordinary lead step under sections 5 and 8, with the caps of section 10 counted from when its turn starts. Longer work goes through `assign` in the background: the marker shows in the group room, the request shows in the receiver's own room, and the one result comes back into the group room from the bot that assigned it.
- Approvals. A card a bot raises while speaking in a group room shows in that bot's own 1:1 room, where it waits for the person. The group room shows one line saying that bot is waiting, which opens its room.

## 15. The work panel
- A document a bot made opens in the panel beside the chat. Clicking a file card of a text, Markdown, CSV or JSON file opens it as a tab of that room's work panel; the chat and its input stay usable while it is open. When a later turn changes the file, the open tab shows the newer version. Other files open in the computer's own app.
- Each bot has its own pages per room. The panel of a room shows the page or app a bot is working on in that room, one tab per bot. A mark by a bot's avatar says it is using a screen.
- The person takes a page over and hands it back with one control each; while the person holds it the bot does not act on it. The first click or key into the page also takes it over, and the bot's avatar reads waiting until it is handed back.
