# Answer spec

## 1. Words
- Person: the user. Korean speaker, not a developer.
- Thread: one chat. The person's main thread is the primary bot's chat.
- Room: one thread, shown in the main window beside the list or in its own window. Each of my bots has one, and so does each friend's bot I can see.
- Teammate: a persistent bot with a plain name, a role in a few words, its own memory. All teammates are equal. There is one team.
- Lead: the model step that speaks in a thread. In the main thread it speaks for the team. In a teammate's own thread it is that teammate.
- Job: work started from a thread that takes more than one model step. It has parts. Each part belongs to the lead or to a teammate.
- Hand-back: what a teammate returns for its part. Never shown to the person as is.
- Friend: another person, added by invite, with one or more bots they let me see. Neither the friend nor their bots are teammates or ever on the team. There is no chat between people, and a friend's friends' bots are not reachable.
- Answer step: the model step my bot runs, as the bot that was addressed, to answer a message from a friend's side (section 13).
- Draft: the text the lead's model writes for the person.

## 2. The one path
Every message the person sends, in any thread of their own bots, idle or mid-work, takes this path. There is no other path. A message the person types in a friend's room is sent to that friend's bot as typed (section 13).

1. Store the message in the thread.
2. First text. There is no separate ack call. The lead's own first sentence is the first visible text: when the message will start work, one Korean sentence of at most 60 characters that names the first concrete step; for a greeting, a thanks or a question the lead answers in one step, the answer itself. No code reads the wording to decide this.
3. Lead step. The lead model gets the context in section 3 and the tools in section 4. It streams text and calls tools. Text it streams is the draft, and it is shown as it streams.
4. Tool calls that finish fast run inline. Work that takes longer runs as a job in the background. The lead's step ends. The input stays usable.
5. A new message while a job runs is injected into the job's lead at its next step. The host aborts the lead's in-flight model call so the message is read at once. Tools already running keep running. The lead decides: answer an aside, change the job's scope, or stop.
6. When every part of a job has handed back, or the job's due time arrives, the host starts one lead step with the hand-backs. The lead writes the one result in the same thread.
7. The host renders the draft (section 5) and stores it. Nothing else touches it.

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
It never sees ids, file-system paths, tool-internal states or other teammates' raw logs.

## 4. Tools
Two menus. Every lead step gets the chat menu: every tool below except the build-menu ones. The build step (section 11) gets the build menu. The model picks. The host makes no tool call for the model.
- search_web, open_page: web reading. Results go into the source table.
- read_file, list_files, move_file: in-box files only.
- write_file, office_build, office_edit: build menu only. In-box files; Word, PowerPoint, Excel. A build verifies its own file and returns problems to the model as tool output. Every tool that works in Word, Excel, PowerPoint or Outlook, reading included, is on the build menu only.
- build(): chat menu. Hands the turn to the build step when a document or file has to be made or changed, or code written or run. The sentence already streamed stays as the first text.
- assign({parts:[{who?, brief, want?, period?}], then?}): starts a job. `who` is a teammate name, or empty for an unnamed helper. A name not on the team adds that teammate. `want` is a count when the ask counts. `period` is the date range the items must fall in. `then` hands one part's result to another teammate.
- steer({job, add?, replace?}): changes a running job's scope.
- stop(): stops every job in the thread and every teammate part of them.
- team({add?, rename?, remove?, restore?, avatar?}): changes the team. `avatar` sets one bot's picture from a PNG or JPEG attached in the chat, one of 8 preset colours, or clears it back to the mascot.
- schedule({add?|list?|remove?}): recurring work.
- remember({subject, value}): saves a fact. Same subject replaces the old value.
- friend({invite?, accept?, remove?, block?, share?, bots?, ranges?, log?, info?, resend?}): makes an invite link, accepts one, removes or blocks a friend (the link closes for the next message), turns a share scope on or off, sets which of my bots a friend sees, sets the allowed address ranges, lists or deletes the exchange log, adds, narrows, stops or lists shared items (`info: {title, text | file, to?, ask?, stop?}`, `{}` lists; any other field is refused; a note in the person's words or a snapshot of a file named or attached this turn, for named friends or all, optionally ask-first), resends a message that was not delivered. Sharing is not sending: the person's sentence is the consent.
- ask_peer({who, question}): starts a job part owned by a friend's bot, or adds it to the job this step started. `who` is a friend name, exact match. The friend's answer is that part's hand-back, byte-identical, with the friend bot's name as its source. A friend that is not reachable gets the message from a stored outbox when it is back; after 7 days it is marked not delivered.
- send / post / message / delete-file / buy: these go through the approval gate (section 9).
- Every tool returns facts: fields saying what happened, the content read, or a refusal with its reason. No sentence for the person, no Hangul. No tool ends the step or becomes the answer.

## 5. What the host may do to a draft
Exactly these three things. Anything else is a spec violation.
1. Stream it into the thread as it arrives.
2. Draw the lead's final text of a turn as one answer card. A sentence the lead wrote before a tool call streams as it arrives and, once the call starts, moves into the live line: it is never drawn as a bubble and never stored. While the bot works, also after an earlier reply has landed, one live line at the end of the thread shows the bot's newest sentence until the next step, then the step the bot is on, in the thread's language; it is gone when the work ends, by answer, error or stop.
3. Attach a file card for each file a tool created or changed in this job.
The host never writes, deletes, reorders, rewords or templates a sentence, and never adds, removes or changes a link, with one exception: a link the app itself made for the person to pass on (a friend invite or reply link in a tool result of this turn) is put in exactly when the reply lacks it or carries a damaged copy. A source is a normal Markdown link the model writes itself, with an address copied from its source table. The host runs no model call that reads the draft.
Three fixed lines are the only host text, from the locale catalog: the stop line ("멈췄어요."), the sign-in/usage line when no model can answer, and the task-limit line when a task has no closing answer and no model call fits within its hard caps. The task-limit line is stored and shown once in the brief's language.

## 6. Jobs, teammates and the one result
- Parts run at the same time. A handoff (`then`) starts the next part when the first hands back, with no input from the person.
- A teammate runs the same loop as the lead, as itself (name, role, memory), with the reading tools and hand_back. It never writes to the person's thread. The host does none of a teammate's work (no search for it, no extra rounds) and never changes what it hands back.
- hand_back({items:[{text, sources:[address], date?}], status: done|partial|nothing}) is the teammate's last call. The tool keeps the teammate working when the part is not finished and time is left:
  - fewer items than `want`, or status nothing, while more than one search round fits before due → the tool returns "keep looking" with the time left, and the teammate searches again with new words taken from the person's ask (broader terms, other sources, the asked period).
  - an item with `period` set and a date outside it is refused with the reason.
  - items without a source are refused.
  These are input rules of a tool, checked exactly. They never change text.
- Ask card: when the lead starts a job it writes the ask card: what was asked, the count, the period, and every constraint in the person's words (tone, language, length, "무릎 때문에 걷기 적게", "정중한 영어"). Steering edits the card. The result step gets the card verbatim.
- The result step: one lead step writes one draft from the card, the hand-backs and the source table. It attributes each part by teammate name. It writes counts and team facts from the data it was given, not from memory.
- Due time: every job has a due time from the size of the job (parts, a `then` chain) and the caps in section 10, never from wording. At due time the result is written with what exists. The lead says a part still working in its row in one plain sentence ("리니어(도윤): 아직 찾는 중이에요. 끝나면 이어서 올릴게요."). When that part lands, one more lead step writes it in the same thread.
- Background: `assign` never waits. Every job runs in the background and its result arrives in the same thread when done.
- Team record: when a job ends, one dated line goes to each teammate's memory and to the team record. No model call.

## 7. Stop and steering
- "멈춰", "그만", "stop" and the other exact stop words stop every job in the thread within 3 s, teammates included. The host posts the stop line. Nothing is marked failed. No banner.
- Any other wording that means stop reaches the lead, which calls stop().
- A mid-work message that adds or replaces scope is applied to the running job (steer) and lands in the same one result. The lead says one short line back ("대구도 넣을게요.").
- A mid-work aside is answered at once in the same thread. The job keeps running.
- A mid-work complaint or thanks gets at most two warm sentences. The job keeps running.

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
Ask before: sending, posting or messaging anyone; deleting the person's files; buying; sign-in and OS permission prompts. Before my bot first messages a friend's bot, `ask_peer` asks the person through the existing approval card, once per friend (a standing approval; removing or blocking the friend forgets it). A message the person types in a friend's room by hand is the person messaging and never asks. A friend request and the answer step's `ask_owner` use the same existing card. Never ask before reading, writing or moving in-box files the person named or the job's own outputs. Never offer A/B choices. The gate code is listed in the factory design (section d) and is never weakened.

## 10. Time caps
first visible text ≤ 2 s; simple answer done ≤ 8 s; one lookup ≤ 20 s; file sort ≤ 30 s; split research ≤ 35 s (with a mid-work add ≤ 40 s); office doc ≤ 60 s (summary ≤ 20 s, edit ≤ 30 s); stop ≤ 3 s; team change ≤ 5 s (second add ≤ 8 s); status ≤ 3 s; handoff chain ≤ 45 s; what the team did ≤ 15 s. A job's due time is its cap minus the time one result step needs.

## 11. Models
- Two tiers: small and big. One table in core maps each role to a tier, the same for both vendors. Each vendor maps only tier to model id and effort.
- Small: the lead on every message in every room, teammates, unnamed helpers, the answer step, background chores.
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
- No key, fingerprint, address, token, message id or state name is shown to the person.
