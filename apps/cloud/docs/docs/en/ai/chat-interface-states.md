---
title: Chat interface states
navTitle: Chat interface states
section: AI
order: 1071
description: Render chat work, sources, and failed turns with the shared chat components.
tags: [ai, ui, solidjs]
updated: 2027-01-01
---

# Chat interface states

Continue from [Chat interface](/en/docs/ai/chat-interface).

## Show meaningful states

Distinguish:

- connecting from generating;
- waiting for approval from running;
- stopping from stopped;
- failed from aborted;
- an empty conversation from a loading conversation.

Keep the Stop action available until the server accepts the abort.

Render tool input and output as data. Do not inject model text as HTML.

### Four places per turn

`createAiChatTimeline` shows every assistant turn in four fixed places, in this
order:

1. **Work line.** One row for everything the reader no longer needs once the
   turn ends: intermediate text, reasoning, ordinary tool steps, image
   inspections (`view_image`), and compaction. While the turn runs, it names the
   current step, such as "Reading orders.csv", with a clock and the step count;
   on phones the count appears once the turn is finished. A step that runs
   longer than 45 seconds shows its own duration instead of its target, such as
   "Running code · 3 min"; after a reload it counts from the reload, since
   blocks carry no start time. While a model call waits for its retry or the stream
   reconnects, the line reads "Reconnecting" without its shimmer, and its clock
   stands. While an approval or answer is pending it says what the turn waits
   for and since when. Once the turn ends, the line leads with ✦ alone and no
   app icons. Without a confirmed outcome the sentence reads "Worked", or
   "Stopped" after a stop. A failed turn reads "Worked" too and says why in a
   notice at its end; a failed turn from an earlier release, which recorded no
   reason, reads "Interrupted". The line and every row of the expanded work
   share one `Chat.Activity` grid: icon, one line of text, meta, duration, and
   the chevron or ⓘ. The line spans the message column, so its right columns
   end on the right edge of the person's messages. The summary shows the step
   count. A failed operation carries its status on the individual step.
   Unclear outcomes and missing access remain visible in the summary.
   The work time stands
   in the duration column, never in the sentence.
   Expanding it shows one row per step at the line's edge, each icon in its
   app's colour without a surface: a text Gustav wrote between steps and its
   thinking as "Thought it over", every other step as its sentence. Raw model
   thinking is never included in step details, read APIs, or live updates.
   Without a separate summary, thinking details show only the available running
   duration; finished steps have no duration card because their individual
   timing is not stored. If its detail button has keyboard focus when it
   disappears, focus returns to the work overview without scrolling. A step's
   outcome is one word in meta: Failed, No access, Rejected, Stopped,
   Cancelled, Waiting for you, or Outcome unclear; a step that went through
   says nothing there. Its details, such as the result, a specific reason, or the whole text of a note, stand in a card behind its ⓘ; the
   row itself never opens. A step whose outcome Cloud could not see offers
   **Check status** in its card, which runs the review's check once per press,
   like **Check again**. A step that waits for the person leads to its
   approval or question from its card, **Go to the approval** or **Go to the
   question**, through `onShowQuestion`, which the Assistant connects to the
   landing of "Waiting for you". The running step's duration counts on the work clock;
   finished steps show none, since blocks carry no start time. A long list
   opens on its newest six rows after one row "Show n earlier steps", which
   opens the earlier ones in place; while the list is open it only grows, and
   the next opening shows the newest six again. Housekeeping, loading tools, skills, and knowledge and reading a
   loaded skill's files, folds into one row such as
   "Loaded tools and guidance · 4 steps" at step level, with the reasoning
   between those steps; it opens in place, its steps on its text edge. A run of
   housekeeping that would hold all but one of the work's steps shows its
   steps directly, so the line never opens to a summary of itself. Consecutive
   calls that differ only in paging, their `offset`, `length`, `limit`,
   `cursor`, `after`, `page`, or `pageSize`, such as reading one file in
   parts, also fold into one row such as "Read file · /products.csv · 3 times"
   that opens in place to the individual calls, provided at least two other
   steps remain outside it. Calls with any other differing argument, such as
   another storage, address book, filter, or written content, stay separate
   rows; so does a failed or rejected call, and text between the calls ends
   the run. A folded row shows its count in meta, so a narrow screen shortens the
   target but never the count. Its
   steps keep their place, open state, and focus while they finish and when
   the turn becomes history. A row a reader sees while the line is open
   never folds away under them, also when reasoning after it or a call's
   arguments arrive later and would make it part of a group; the next time
   the line opens, it folds like in history. The line opens on a click, Enter,
   or Space in every state, live or finished,
   also while its clock ticks, and stays open while new steps stream in. Opening
   or closing it never scrolls the conversation; afterwards the conversation
   follows new steps only while its end is still in view.
   Every step stays there, including results and actions, so their details
   remain reachable. A step that acts on something reads as its sentence: what
   it will do while it runs, what it did once done, such as "Wrote report.md",
   and what did not happen after a rejection. A Code check (`code_check`)
   reads "Checking the Code" while it runs, and its row names the outcome in
   words with its own icon: "passed", "3 findings", or "not passed". When the
   host provides `fileUrl`, an expanded
   `view_image` step of a chat image shows that image below its input and
   output, as a small thumbnail with a fixed box that loads lazily through the
   chat's file route, so it shows only what the reader may open and nothing
   above it moves when the result arrives. Its alt text is the start of what
   the step saw, the image description or the answer to its prompt. With the
   host's `onOpenFile`, the thumbnail is a button that opens the file larger;
   its name is that action, and the alt text describes it. Without `fileUrl`
   the step shows no thumbnail. Historical routine results remain readable in
   the chat without run controls. Operators retain the run logs as an archive.
2. **Results.** Presented files and native code views, charts, cards, and
   capability tables in the order they were made. A later result with the same
   target, such as the same file path for `present`, replaces the earlier one
   at its place. A running delivery
   takes a place once its arguments have arrived, so a new version never shows
   a frame of its own first. A capability table shows the summary and links of
   its result above it. An approved call or a Cloud action that returns a table
   shows the table here and its receipt in place 4. Charts and tables sit on the
   same surface as the answer. Use **Copy** or **Maximize** beside the title.
   The enlarged chart also offers a table of its data.

   A single line with increasing dates can show the latest value and its
   change since the first point. If the last 15 days contain at least two
   points and exclude earlier data, choose **15 days** to narrow the chart
   and recalculate the change. **All** restores the full series. The enlarged
   chart shows the selected range. Groups, forecasts and charts with a fixed
   horizontal range keep their original axes.

   While the model still writes a
   chart's arguments, the work line says it prepares a chart. Text output of
   `cld assistant`, interactive or not, prints chart data tables (one per chart
   for a group) and a card's title and value instead. Series legends wrap below
   the chart. A dated line with a summary uses 11 to 18rem depending on the
   available width. Other charts use 18rem by default, 8rem for
   sparkline, 10rem for stat and 12rem for barGauge. A single chart whose
   drawing is taller, such as a bar chart with many rows, takes that height up
   to 40rem and scrolls inside beyond it; charts of a group and chart views that
   load later keep 18rem. A group stacks 2..6 charts;
   `layout: "grid"` uses two columns when the chat column is at least 42rem wide,
   and one column on phones. With `linkX`, line charts of the same x type share
   a cursor on hover, arrow keys and tap. A phone tap pins it; dragging scrolls
   the page. Each chart keeps its own y axis.
   A card shows one stat tile, the same look as stats views; its `tone` is
   not shown, and its trend stays neutral because a card does not say whether
   up is better. A presented `/views/*.view.json` file renders inline
   as a chart, group, table, stats, details or explorer. Stats show 1..6 comparable key
   figures above charts, each with a small sign before its name (its `icon`,
   otherwise a neutral sign) and optional scope text, sparkline and change;
   use them instead of several cards or stat charts for computed figures.
   Details show one record's 1..100 exact fields, such as a checked invoice,
   as read-only rows. Table ref columns and details ref fields show Cloud
   objects found by a script instead of Markdown links. They carry only
   `{type, id, title?}`, never a URL; on click, a confirmation precedes opening
   through the owning app's reader with the viewer's current access. The finished
   `present` summary reserves its height while loading;
   group summaries list each chart's kind and title, so every frame reserves
   its own height. Stats summaries carry per-item booleans for sparkline, sub, delta
   and comparison to reserve the exact tile height; details summaries carry the
   field count and the label, reference flag and text length of the first
   twelve fields, so wrapped values keep their room on a phone. These
   summaries contain no values. A card's text wraps instead of being cut off. While the call runs, the work
   line names the step and the place stays empty. Table header labels stay on one line and the table
   scrolls sideways, so up to eight rows fit the reserved height on a phone.
   Chart, group and explorer drawings load when Chat first shows one. Their
   headings, controls and plot areas reserve the same space while the code and
   data arrive. A drawing that came from the server stays visible until its
   browser code is ready, including when reopening history. Its accessible name
   remains available, “Loading chart” is announced politely, and its controls
   look disabled until they can respond. If that code cannot
   load, that chart shows **The chart could not be loaded** with **Reload**.
   The composer, sidebar and other chat controls remain usable while charts load
   and if loading fails.

   A table with `search` or `groupBy` shows a search field or a group choice
   beside its title. The summary reserves their space while the controls load,
   then shows them disabled until the file arrives. If the controls cannot load,
   a notice offers to reload the page. Stats also keep their reserved tiles while
   loading; if their display cannot download, the same notice offers a reload.
   Search matches the shown cells and never leaves the browser; Copy data keeps
   every row. **CSV** and **JSON** download all rows of that table, including
   any totals. The export uses the declared columns and reference titles.
   JSON keeps numbers as numbers and lists totals separately in `footer`.
   A column's `priority` hides it on a narrow table, and each row's
   details button shows the hidden values.
   Readers validate the file again; missing or invalid data shows unavailable
   in that frame. A group chart that cannot be drawn shows unavailable in its
   own frame. The CLI fetches and validates views and prints their tables
   (first 100 rows per table, plus a table footer), or `View unavailable: <path>`.
   Stats and details use Field/Value tables; reference text includes `(type:id)`.
   An explorer shows one typed dataset in up to six chart views and a table, picked
   in the header's switcher. Its summary lists the view ids, labels and kinds
   and the `step`, `filter` and `compare` flags, so the slider row and the row
   with the series filter and the comparison pin are reserved before the file
   loads. Those rows never wrap: the slider spans the block, and a long column
   label, step name, filter label or step label in the pin is shortened on one
   line. The step name keeps the width of the longest one, so the slider never
   resizes while stepping. The chart, its legend and the table share one
   18rem viewport, also on a phone. The series filter shows the chart's colors
   only while the shown view colors its series by the filter column. A view
   that draws no value of the shown rows says so in the reader's language
   instead of showing an empty plot; only the shown view is drawn. Filtering
   removes rows from every chart and the table; the step starts at the last
   step in row order. Pinning a step and
   moving the slider adds that step as dashed lines or hollow scatter points in
   the same colors. Comparison needs a step and line/scatter views. Numeric
   axes and heatmap color bounds cover the whole dataset, so filtering and
   stepping never rescale them; date x axes follow the shown points. A selected
   row stays selected across charts and the table. The table renders up to 100
   rows of the current state, including the pinned step, in the reader's sort;
   **Copy data** copies all of them and, like a table view, puts an
   apostrophe before text that a spreadsheet would read as a formula. Explorer
   files contain plain data,
   validated on write and on every read. Filtering, steps, comparison,
   row selection and sorting run in the browser and reset on reload. The CLI prints the title,
   subtitle and the table of the initial state: the last step with every filter
   value visible (first 100 rows).
   [Tools and approvals](/en/docs/ai/tools-and-approvals) defines these contracts.
3. **Newest text.** While the turn runs this is a status: a new text replaces
   the previous one in the same element once its first sentence has streamed.
   A text that ends the
   turn so far may still be the answer and keeps answer typography. As soon as
   a step starts after it, it reads quietly in the muted, smaller style of the
   intermediate texts in the expanded work line, also while an approval or
   survey waits for the user; its card says what is asked. It changes together
   with the work line's new step and keeps its line height. A quiet text
   longer than three lines shows three, its last line fading, and a chevron
   beside its first line shows the rest; the chevron keeps its place when the
   text opens or closes, and a new status starts closed. Keyboard focus on a
   link in the fading or hidden part opens the text and keeps the link in view. While the turn runs,
   the place keeps the height of the text before it and the height a quiet
   text has as the answer, also when the chat opens while a step runs, but
   never more than a three-line status: short statuses and short answers move
   nothing, and a long text that is replaced or turns quiet leaves no empty
   space behind. A long quiet text that becomes the final message unfolds
   below its first lines.
   Finished, it is the final message in answer typography: the turn's last
   text, even if a tool call followed it. A stopped or failed turn keeps the
   answer it had begun after its last step in this place; a status written
   before a step stays in the work line. A failed turn ends with a notice that
   names the reason and that what is there stays; a stopped one ends with a
   quiet line and **Answer again**. A turn that finished its steps but left no
   text, result, or action, such as a model's empty answer, never ends in
   silence: a notice says the answer ended without any text and offers
   **Continue** and **Answer again**. Cloud stores such a turn as failed with
   `provider_stopped`, and the chat shows that notice for it as well.
4. **Actions.** Open approvals, surveys, editors, and secret prompts, and
   receipts for capability actions and for every approval the user decided.
   The question and result use the same card: a sentence with typed chips,
   Cloud's reason line, a preview of the thing, two answers naming the deed and
   target, and one outcome line. The model's `approvalReason` is not shown.
   Reasons come from the review or declared policy; legacy reviews and Actions
   without a policy read `app_asks`. On phones the card wraps within the chat.
   Where offered, the quiet **Yes, and don't ask again in this chat** link
   remembers the reviewed scope. **Always approve** is no longer offered;
   earlier choices still apply until the next major release.

   Cloud stores the review with the tool call before asking, so reloads keep
   the sentence, chips, and preview even after the app changes. Legacy reviews
   keep their original question and details. The outcome is running, done,
   rejected, not run, or unknown. A receipt states only what the app confirmed.
   A pending approval at the end of a stopped turn reads as not run. A question
   nobody answered before its turn ended reads as expired and offers **Ask
   again**, which sends a visible message through `onContinueTurn`. An answer
   that did not reach the server says so and offers **Answer again**.

   After an unknown outcome, a review's `check` Query runs once. `done` and
   `not_done` settle the card; `pending` and failed checks keep the unknown
   line. **Check again** runs only this Query once per press, never the Action.
   Without a check, there is no repeat button. Connect `onCheckAction` to the
   controller's `checkAction`; propagate failures to the card. See
   [Tools and approvals](/en/docs/ai/tools-and-approvals#read-an-action-outcome).

   Outcome times use the reader's zone. Pass `timeZone: getTimeZone(c)` from
   the page to `createAiChatTimeline` so history and the first browser render
   agree. Old history without a time shows none. Links without titles read
   "Open", "Edit", or "Download" in the reader's language.

A turn without tool calls or compaction, such as a plain answer, a steering
marker, or an answer with only reasoning, has no work line unless the person
opened its running work overview. That overview remains until they close it.
Its texts form the message. While such a turn reconnects, a calm "Reconnecting"
row stands at its end, where it moves nothing above it. Pass `reconnecting`,
such as
`() => chat.streamStatus() === "reconnecting"`, to `createAiChatTimeline` so
a lost connection shows like a model retry; Assistant then leaves the
composer's reconnecting notice to chats without a running turn. Steering and accepted survey answers split a turn into segments; each
segment has its own places, and only the last one shows the duration.

The work time is wall time minus time spent waiting for approvals and other
user actions. History uses the loop's durable timing; the live clock stands
while the turn waits for an approval or an answer and continues from the same
value afterwards. A tool the browser runs by itself, such as a Chat code run,
counts as work, live and in history.

After a turn ends, its work sentence names at most two confirmed outcomes.
Reading an automation does not count as changing it. Example counts come from
the last test of the current draft, including failed examples; a later change
replaces that count with "No examples yet". A calculation after reading a file
reads "Analyzed a file". Stored files count once per returned path; presenting
an existing file does not add one. An automation's effect and its counted
examples read as one finding, such as "Prepared the automation · 3 of 3
examples succeeded"; other parts join with a comma. Step counts, failures and duration stay outside the
sentence. The sentence is never cut mid-word: on a phone the line is 44 px
high and the sentence may take two lines, and the step count gives way only
where what did not go through stands beside it. The full sentence is also in
the line's title.

Screen readers do not hear the work line's ticking clock or a status while it
streams: both sit outside the conversation log's live announcements. A status
is announced once it is complete, a waiting approval as one short line such as
"Approval needed: Send email to jana@example.com" without moving focus, and the end of a turn with
work as "Answer ready". A plain answer without tools streams into the log as
before.

The live turn and its history share one layout function and the same timeline
item ids, `ai-turn:<turn id>:<segment>`. A segment is named by what opened it:
`start`, `steer:<steer id>`, or `survey:<call id>`. Consecutive steering
messages open one segment, and loading older history renames none. Results and
actions are keyed by their call. When the turn ends, the work line changes its
text and the message actions appear; nothing else moves, and host views such as
a running code job keep their state. Copy copies only the final message.

Under the final answer sit quiet icons: Copy, Answer again, Helpful, Needs
improvement, and More with More detailed, More concise, Continue in a new chat,
and Response details. Answering again and its variants retry the person's message
the answer belongs to; the person's own message offers Copy and Edit and try again.

A retry deletes every later message. When the chat goes on after the answer,
Cloud first asks with `Dialog.confirm` and names how many messages it deletes.
This holds for Answer again, More detailed, More concise, the **Answer again** of
a stopped or empty answer, and Edit and try again. At the newest answer it does
not ask. Cancel, Escape, or Android's back gesture changes nothing.

The number counts the messages that stand after that answer: the person's,
Gustav's, and those an automation wrote. An answer counts once, whatever its
steps. The retried message and its answer do not count, because they are made
anew. Quiet lines, such as an alarm's, and queued messages do not count. Cloud
counts the messages the window shows, and asks again when more arrived while the
question was open. Edit and try again gives way to the question: Cancel opens it
again with the changed words.

Needs improvement, Response details, Continue in a new chat and Edit and try
again open Cloud's dialogs. A host built with `@k2b/ui/v2` passes
`messageDialogs: aiMessageDialogs` from `@k2b/cloud/ai/v2` in `AiChatActions`,
and they open as v2 dialogs; their code loads with the first press. A dialog that
sends keeps its words when sending fails, says why, and tries again with its main
action; it closes once it sent and gives the focus back to the action that opened
it. Without `messageDialogs`, Cloud's v1 dialogs open. A host's own
`editAndRetry` should pass the words in its field and a `leave` function that
closes the dialog to `send`. Cloud then asks in the dialog's place and opens it
again with `draft`, whose words it shows and which it sends at once when
`draft.send` is set. Without them, the question opens above the host's dialog.

### Sources

Gustav cites a Cloud resource or web page right after the statement that relies
on it, as a numbered Markdown link to its exact href: `[1](/open/mail.thread/~…)`.
The answer shows the number as a small grey chip that opens the link, and a
"Sources" row under the finished answer lists each cited source once, in number
order, as a pill with its number, the owning app's icon tile, and its title. The
title and app come from the turn's own tool results; a source no result names
keeps its number with the app's name or the web page's host. Only completed calls
name sources, and the chat never builds a link the answer did not cite.
A model that writes bare numbers ("[1]") and adds its own sources paragraph or
list at the end ("Sources: [1] …") gets the same result: the numbers become
chips with the destinations of that paragraph, which leaves the answer, so the
sources appear once and the row matches the numbers in the text.

Turns with a work line, results, actions, or a failure notice span the full
message column, so disclosure chevrons share one right edge. Plain prose keeps
the reading width.

### Failed turns

A failed turn keeps its results and receipts in place and ends with a danger
notice with the short title "The answer was interrupted." and the reason in
the description, in the reader's language,
such as "The model service did not answer. The results so far are kept." The
reason comes from `meta.turnError` on the turn's last message, see
[Failed turns](/en/docs/ai/chat-runtime-and-streaming#failed-turns); the
provider's own message never appears. A turn that failed before the model
answered, or right after an accepted survey answer, shows the notice where its
progress stood, under the same timeline id; this includes a request forwarded
from another chat.
A turn whose last step failed and that ends without an answer also fails and
shows this notice.
Screen readers hear the notice once when the turn they followed fails.

A host can supply `AiChatActions.renderTurnErrorAction(error)` for a remedy
specific to its own failure. Resolve its visibility from the current viewer's
permissions. Assistant links Core's unpriced-model rejection to **Model
management** for administrators only; other viewers receive the explanatory
text without a link. The remedy loads when a failed turn needs it.

After `interrupted` and `sender_refused`, the notice offers **Try again** if the host
supplies `AiChatActions.onRetryMessage`. It answers the person's message again and
removes what came after it, so only the newest answer offers it, while no turn runs. If
`onRetryMessage` or `onContinueTurn` rejects, the notice says so at the button. For
`onRetryMessage` it shows the message of the error, so word it for the person. Supply
`AiChatActions.newestMessageId` from the controller too: **Edit and try again** passes on the
newest message from when the person agreed, so a message that arrives after that is not deleted.

When the failed turn is the chat's newest, no turn runs, and a new turn can
finish the work, the notice offers **Continue**. Supply
`AiChatActions.onContinueTurn(message)` and send `message`, a visible request
in the reader's language to pick up where the turn stopped, through your
normal send path. The person then sees what was asked, and the next turn sees
the failed turn's finished steps. A call the failed turn left open reaches the
model as not returned, so it checks the call's effect instead of repeating it
blindly. A full context, a used-up usage limit, or lost access would fail the
next turn the same way; their notices name the next step instead of offering
**Continue**. Each callback enables its own button: `onContinueTurn` enables **Continue**,
and `onRetryMessage` enables **Try again** and the message menu's **Retry**. When your send path goes
through the conversation draft, as the controller's `send` does, sending
replaces what the person was writing; save the composer's content back
afterwards, also when sending failed.

The controller's `error()` does not repeat a failure that the failed turn shows
in its notice; it matches the turn by `AiConversation.runTurnId` or the
`turnId` of `turn_finished`. A failure without a recorded reason, such as a
failed compaction, still reaches `error()`.

Capability titles and application icons come from the saved presentation.
Approval prompts retain their application identity and explicit decision
controls. Surveys, charts, cards, presented files, editors, and capability
tables remain visible results. The saved presentation remains readable when an application
is temporarily unavailable. Cloud's built-in tools, including every code
tool, show a name in the reader's language, such as "App check" or
"App-Prüfung"; a test fails when a built-in tool has no English or German name.
Other tools without a presentation show their tool name in words.

A successful result with a valid [`view`](/en/docs/platform/capability-views)
renders inline, outside tool summaries, under Cloud's origin line "App · Title"
with **Open large** and the data toggle. The server binds the view when it reads
the conversation, so restored history and live updates show the same blocks
without optional application branding and without duplicating them. Results
without a view remain compact; errors and approval requests retain their own UI.

Hosts can supply `AiChatActions.resolveFileLink(href)` to resolve a Markdown link
against the current conversation file manifest. Return `{path, href}` with a
reloadable host workspace URL, or `null` for ordinary links. Plain clicks invoke
`onOpenFile(path)`; modified clicks retain native navigation to that workspace
URL. Assistant resolves only existing current-chat files and same-origin links,
and any path below the chat's working folder `/temp/`, whose files its snapshot
counts but does not list; the workspace reports such a file if it is gone.
Conversation file paths are not website URLs; agents deliver files with `present`.

`present` also accepts `{ref: {type, id, revision?}}` for a real resource returned
by an application. Supply exactly one of `ref` and `path`. The platform reads the
registered Type reader with the current person's authority. A missing, forbidden
or mismatched revision fails closed; model-supplied titles and URLs are not a
fallback. The result carries the provider's current summary and routes, never
its private data object. Reader batches use `AI_RESOURCE_PRESENTATION_LIMIT`
(100 references, eight at a time) and a shared `AI_RESOURCE_PRESENTATION_TIMEOUT_MS`
(15 seconds). Both are exported from `@k2b/cloud/ai/server`; a request owner must
allow this budget before answering, then restore its normal idle timeout.
The timeout constant is also exported from the browser-safe `@k2b/cloud/ai/browser`.
`readAiResourcePresentations({refs, authority, locale, signal})` returns a map
keyed by `JSON.stringify([type, id])`; supply the current request authority,
never an actor reconstructed from a stored result. Missing entries are unreadable,
missing or stale resources.

Assistant renders a resource result as a provider summary and opens it in a tab.
SSR and context snapshots use the label saved when `present` delivered the
reference; they do not wait for provider discovery or resource reads. A card
in the context box keeps its saved title after deletion or loss of access without
refreshing it; opening the result rechecks access and shows an unavailable state
if the resource can no longer be read. A card
without that label reserves the same height with a generic loading label. The
first client render matches SSR, then the mounted card reads the current
presentation. Each restored tab and reload resolves the reader again. Only identity is
stored in the tab; cached titles and routes do not restore access. A reader's
optional `frame` link opens its authorized `PanelLayout` page through the shared
frame host. Without it, the tab shows the summary and an **Open** link to the
provider's ordinary page, in the top-level window. The provider owns editing,
review, send and undo; Assistant handles no app-specific actions or data.

Mail's draft create and update capabilities return the real draft reference and
revision. Its reader supplies the draft summary and composer frame route for a
writer. Opening the result edits that draft, including its sender, CC, BCC and
attachments. Sending uses Mail's normal safety review, revision/content hash,
send command and undo window. A `.eml` result without a resource reference
remains a read-only file preview.

Custom chat hosts may implement `AiChatActions.renderPresentedResource(ref)` to
read and draw an authorized card. Without a renderer, the shared chat draws a
generic resource permalink, without a cached resource title.

In Assistant v2, **In this chat** is the permanent overview of recent
results, files, sources and alarms. Use **+** to open one detail tab.
Selecting another detail replaces it. Close the detail to return to the
overview. The chat menu and the information button open the same overview.

The overview combines the three latest uploads, saved files and delivered
results. A file and its delivery share a row. **Context used** shows the
Project, recent sources, a memory and a Skill when available. Open a Project,
memory or Skill to see the full context. Scripts and upcoming alarms have
their own section. Missed alarms that you can catch up on appear first.

While a response is running or waiting for a decision, the chat menu
disables completion and archiving. The archive entry explains how to proceed.

With room beside the chat, the panel floats at the right. It starts at
288 px. Drag the inner edge or use the keyboard to resize it between 280
and 560 px, subject to the room left for messages. Enter or a double click
resets the width. The upper right **×** closes the panel. The information
button brings it back. The `assistant_chat_panel` cookie records the width
and collapsed state for the next page load. Smaller views use a sheet.
The chat needs no header row for these controls.

The first file added while reading a chat opens the panel. A later upload
or a refresh leaves a closed panel alone. New rows get a temporary dot.
While someone reads the panel, changes wait behind a count of new items.
When updates arrive, the selected tab stays open as long as it is available.
An expanded preview stays in place and reloads when its file changes.
Switching chats returns to the overview with previews closed.
Recordings and other audio files have distinct icons.

Chats with five or more entries have chapter markers along the left edge.
The current marker follows the reading position. Hover or focus to preview
a question and answer. Use the arrow keys to move between markers, Enter to
jump and Escape to hide the preview. A tap jumps directly on a phone.

Web tabs accept absolute HTTP and HTTPS addresses without embedded credentials.
The same rule applies when creating, saving, restoring, or opening a web tab
in the browser.

Things open as tabs in a workspace beside the chat, built from `Panes`
(`@k2b/ui`) unchanged: tabs with a grip, **Add pane**, **Arrange** (two,
three, stacked, tabs) and the same menu on a right click, dragging with a
preview, shadow edges between panes, and the one-time arrange hint, whose
dismissal the `assistant_panes_hint` cookie keeps. The chat stays at the left,
at least 360 px wide, and the workspace takes the rest behind a shadow edge.
Every pane has the same head: the title, one meta line (kind, size, the
sentence the assistant gave a result), at most two actions, and **…** with
**Show in chat**, **Ask Gustav about it**, **Copy link**, and per kind
**Download**, **Save to Files**, **Delete from the chat**, **Open in your own
browser**, then **Pin** (kept by **Close others**), **Close**, and **Close
others**. A view file the assistant delivered (chart, table, key figures …)
opens drawn as in the chat by `CloudViewFile` from `@k2b/cloud/ai/ui`, never as
its JSON; its meta line names what it shows instead of an extension and size.
A tab's content is made once and moves between panes, so switching
and arranging keep a run or an editor. Which tabs are open, how they are
arranged, and which is in front belong to the chat and the person: Assistant
keeps them through `GET` and `PUT
/api/assistant/workspace/conversations/:id/tabs` (see [Assistant chat
workspace storage](../operations/assistant-chat-workspaces.md)), another chat
shows its own tabs, and the URL's `workspace` parameter names the front tab and
wins on load. On phones an open thing fills the screen, with **To the chat**
above the row of tabs; Panes reports a choice there through `onActivate`, so
the URL and the next device follow it.

**Open as tab** and **Show all** open the tab **In this chat** with the chat's
whole list, in this order: what needs attention, **Results** (files and
visualizations the assistant delivered, each with the sentence it gave),
**Your files** (uploads and voice recordings; an upload the assistant hands
over with `present` stays here), **Sources** (read web pages,
each web search with its query, and the Cloud items a tool call read, bundled
per call, without stored previews), **Working files** (everything below
`/temp/`, grouped by folder, with the storage used once it passes 70 % of the
limit), and **Context** (Project, Skills the chat used, memories remembered
from it, and Secrets). Sources, Working files, and Context
start collapsed; collapsed content is not rendered. The box's Sources line
opens the tab **Sources**, its Context line the tab **Context**.

The newest results stay on top: all results of the latest turn that delivered
one, however old, then other results of the last 24 hours up to six entries.
Older results, and every other long list, group by day for the last seven days
and by month before that. The grouping uses the snapshot's server time and the
viewer's time-zone cookie, so the server render is final. While the pointer or
focus is inside the tab, it keeps the state someone reads: new results
raise a **New · N** count in the heading, other changes an **Update** control;
leaving the tab or selecting the control shows them. After a touch inside,
the state holds until a touch outside, because touch has no hover. Opened groups
and a working folder's loaded files stay open through live changes and
deletions. Live changes reload the snapshot at most every 500 ms; the live
updates acknowledge a change only once that reload succeeded, so a failed one is
tried again. Selecting a result's title loads the chat up to the message that
delivered it, scrolls to the delivery (`data-call-id` on the present row,
`data-presentation-id` on a visualization), and adds a `?message=` history
entry. A search at the top of the tab queries `GET /api/assistant/workspace/conversations/:id/sources`, which
takes the sources route's parameters and shows an app only while the viewer may
read it, under its current title. It finds results by title, description, or
path, and files and sources the chat read; Project context it never read stays
under Context. **Sources** shows the newest 100 and loads older ones from the
same route; a new first page starts the loaded pages over. More than 200 working
folders or 100 loose working files are counted, and search finds the rest.

The tab offers a trash action on uploads, voice recordings, and working
files, and in the menu of a delivered file. It appears on row hover or keyboard
focus and stays visible on touch devices, and its label names the file. After
confirmation, Assistant deletes the file through the conversation file route,
closes the file's open workspace tab, reloads the list, and moves keyboard focus
to the row that takes its place. A file that another tab or the CLI already
deleted counts as deleted; other failures keep the file and show the server
message. Shared Project files stay read-only under Context. A working folder
can be deleted as a whole after confirmation; the confirmation names the
results stored in it, because they go with it.
Deletion never rewrites the chat history. Earlier messages keep their text; a
Markdown link to the file becomes an ordinary link, opening a presented file
reports `File not found`, and an image attachment shows its icon instead of the
thumbnail.

The work line and housekeeping groups never open by themselves. Explicit disclosure choices
survive streaming updates, the end of the turn, and a reload in the same browser
tab when session storage is available.

Generic tool rows and disclosures use `Chat.Activity` from `@k2b/ui`. Cloud
only supplies protocol-derived labels and specialized bodies such as web search
results, first-party favicons, structured data, and approval controls. Keep
those domain renderers in Cloud instead of duplicating the shared activity
shell. Use `defaultOpen` for the initial disclosure policy; hosts that must
preserve a person's choice across a remount can control it with `open` and
`onOpenChange`.

An active response always ends with the shared streaming state of
`Chat.Message`, including before the first model block arrives and after a
steering message that waits for the next model call. Until the model takes up
that message, the segment above it keeps its live work line. The streaming
state renders the minimal three-dot progress indicator; do not add a separate
generating activity or label. The live work line sets `busy` on
`Chat.Activity`, which moves a quiet text-color-to-transparency shimmer across
its icon and label instead of adding another loader or pulsing the accent
color. Reduced-motion clients keep the same text static.

While a model call waits for its
[retry](/en/docs/ai/chat-runtime-and-streaming#transient-provider-failures),
the live turn ends with one **Reconnecting** activity row (German: **Verbindung
wird wiederhergestellt**) without the shimmer. Earlier rows keep their place,
and the next turn event removes the row while the model's output continues in
the turn's places.

Action cards span the message column. The sentence wraps and keeps its typed
chips; the preview and two decision buttons stay within that width on phones.
Every value needed to decide belongs in the review. Technical arguments, when
available, are secondary to the reviewed consequence.
