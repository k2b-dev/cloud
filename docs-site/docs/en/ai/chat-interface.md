---
title: Chat interface
navTitle: Chat interface
section: AI
order: 1070
description: Present conversation state, tools, approvals, and failures with the shared chat controller and components.
tags: [ai, ui, solidjs]
updated: 2026-12-01
---

# Chat interface

Compose Cloud chat from two layers:

- `@k2b/ui` owns the generic timeline, message shell, composer, attachments,
  model selection, commands, context usage, loading, and accessibility.
- `@k2b/cloud/ai` owns the controller, session protocol, persistence,
  tools, approvals, files, retry, fork, and steering policy.

Cloud adapters project protocol state and payloads across that boundary. There
is no second Cloud-specific chat component set.

## Compose a Cloud chat

```tsx
import type { AiPeopleModels } from "@k2b/cloud/ai";
import { createAiChatController } from "@k2b/cloud/ai/solid";
import {
  AiChatActionsProvider,
  aiChatModelOptions,
  aiComposerSendInput,
  createAiChatTimeline,
} from "@k2b/cloud/ai/ui";
import { Chat } from "@k2b/ui";
import { createSignal } from "solid-js";

export function ItemChat(props: {
  itemId: string;
  models: AiPeopleModels["options"][number][];
  selectedModelId: () => string;
  selectModel: (id: string) => void;
}) {
  const chat = createAiChatController({
    baseUrl: `/api/inventory/ai/items/${props.itemId}`,
    trackViewedState: true,
  });
  const [draft, setDraft] = createSignal("");

  const Conversation = () => {
    const items = createAiChatTimeline({
      messages: chat.messages,
      activeTurn: chat.activeTurn,
    });

    return (
      <Chat>
        <Chat.Timeline
          items={items()}
          loading={chat.loadingConversation()}
          hasMore={chat.hasMoreHistory()}
          loadingOlder={chat.loadingOlder()}
          onLoadOlder={chat.loadOlderMessages}
        />
        <Chat.Composer
          value={draft()}
          onValueChange={setDraft}
          models={aiChatModelOptions(props.models)}
          selectedModelId={props.selectedModelId()}
          onModelChange={props.selectModel}
          state={chat.runStatus() === "stopping" ? "stopping" : chat.running() ? "running" : "idle"}
          onSubmit={(input) => {
            const payload = aiComposerSendInput(input);
            return input.intent === "steer"
              ? chat.steer(payload.message ?? "")
              : chat.send({ ...payload, model: { id: props.selectedModelId() } });
          }}
          onStop={async () => {
            await chat.abort();
          }}
        />
      </Chat>
    );
  };

  return (
    <div class="k2b-ui">
      <AiChatActionsProvider
        actions={{
          onApproval: async (request, input) => {
            await chat.respondToApproval(request, input);
          },
          onCheckAction: (request) => chat.checkAction(request),
          onFrontendToolResult: async (request, result) => {
            await chat.submitFrontendToolResult(request, result);
          },
          fileUrl: chat.fileContentUrl,
        }}
      >
        <Conversation />
      </AiChatActionsProvider>
    </div>
  );
}
```

Keep the `k2b-ui` scope on the nearest stable application root and import
`@k2b/ui/styles.css` once in the application stylesheet.

Completion activities render with the initial chat timeline on both server and
browser. They need no preload hook. The owner sees a short first-line preview
of the target answer and its result link; failure and cancellation have their
own wording. The result link identifies the saved turn and message. If a retry
removed that answer, the old activity opens the target chat without selecting
a different answer. Answer details open immediately and show loading feedback
while their optional presentation code loads.

Each entry of `AiPeopleModels["options"]` carries `contextWindow` when the
model catalog knows it. Pass it as `contextUsage.contextWindow` to
`Chat.Composer`, so the usage ring shows how full the chat's context is and
turns to the warning colour at 85 %. Without it the ring follows only the other
sections, such as a budget.

The controller exposes:

- conversations and active conversation state;
- messages, active turn, and stream status;
- history and timeline loading;
- send, steer, abort, retry, fork, and compaction;
- approval, outcome-check, and frontend-tool actions;
- file URLs and file counts;
- one error state for the active chat.

`createConversation(input, beforeOpen?)` returns `null` on failure. When the
new chat becomes active, `beforeOpen(conversation)` runs in the same update.
Use it to move local state, such as a draft, to the new chat ID, so that views
keyed by that ID never show the chat without that state. `creationErrorStatus()` exposes
the HTTP status when the controller reports a creation failure, or `null` when
that status is unavailable. Applications can distinguish a definitive refusal (such as an unavailable
creation replay) from an uncertain write; retain local drafts in either case.

After a lost turn response, `uncertainSubmissions()` maps conversation IDs to
their confirmed submitted draft revisions. Those conversations reject further
saves and sends until resolved. `reconcileSubmission(id)` checks the exact
server record; `retrySubmission(id)` first checks it, then deliberately retries
the frozen submission if still unknown. Neither operation saves a new draft.
They return `accepted`, `unknown`, or `none`. For the active conversation,
acceptance also waits for its post-submission draft to load; a failed refresh
keeps the draft locked and can be retried. Keep unresolved local content and
later edits separate, and prevent panel removal while the outcome is unknown.
The controller's pending identity is in memory, so native page departure still
needs the application's unsaved-state warning.

The controller consumes a transport-neutral conversation event stream over the
conversation SSE route, like the CLI; `streamTransport` replaces it for an
application-owned chat endpoint. Changing chats closes the previous stream and
opens one for the new chat, and every connection starts from a fresh state
snapshot, so a frontend tool runs once and a resolved approval does not
reappear. When the open stream of a running turn delivers nothing for 45
seconds, one worker lease, the controller subscribes again and continues from
the turn's saved state, so a lost update such as the end of the turn heals
within a minute. The wait starts with the stream's first event, so a slow first
snapshot is never cut off, and a stream that reconnects already starts from a
fresh snapshot. A turn that waits for an approval, an answer, or a frontend
tool is not silent; once the server accepts the action, the turn runs and is
watched again. When access to the conversation ends, the controller stops the
stream and shows, in the page's language, why the chat cannot continue,
instead of reconnecting. `refreshActiveConversation()` does the same and
resolves `false` when the chat is gone, so a caller does not retry it; an
answer that a newer refresh or opening of a chat overtook changes nothing.
Opening a chat that is gone shows the same reason. Reopening or refreshing the
chat, or acting in it, subscribes again; the error clears once the new stream
connects.

For microphone input shared across applications, use the browser
[Live dictation source](/en/docs/ai/live-dictation). It supplies append-only text
events; the host owns insertion and draft persistence. Its server availability
helper lets SSR decide whether to render a microphone.

Lists, Sources, files, dictations, and Project context refresh through
[AI live updates](/en/docs/ai/chat-runtime-and-streaming#ai-live-updates)
on `/api/ai/live`, not through the conversation stream.

## Set a model outside the composer

A model setting outside the chat, such as a Project's default model, uses
`AiModelField`. A page built with `@k2b/ui/v2` imports it from
`@k2b/cloud/ai/v2`. A v1 page imports the same name from `@k2b/cloud/ai/ui`.
Both take the same props.

```tsx
import type { AiModelRequest, AiPeopleModels } from "@k2b/cloud/ai";
import { AiModelField } from "@k2b/cloud/ai/v2";

export function DefaultModel(props: {
  models: AiPeopleModels | null;
  failed: boolean;
  retry: () => void;
  value: AiModelRequest | null;
  onChange: (next: AiModelRequest | null) => void;
}) {
  return (
    <AiModelField
      label="Default model"
      noneLabel="No default"
      state={props.models ? { status: "ready", models: props.models } : props.failed ? { status: "error" } : { status: "loading" }}
      onRetry={props.retry}
      value={props.value}
      onChange={props.onChange}
    />
  );
}
```

The field follows these rules:

- **The value is controlled.** `value` is the saved `AiModelRequest`, or `null`
  for no default. The field calls `onChange` with the new request and keeps
  no state of its own. A saved value stays in the list even when it is not
  available right now.
- **The choices.** The list holds the empty choice (`noneLabel`), then the
  model classes assigned by the administration, then the models outside them.
- **The hint.** The v2 field shows the subtitle of the chosen class, or the
  reason the chosen model is unavailable. Without either, it shows
  `description`.
- **Loading and errors.** With `{ status: "loading" }`, the field is disabled
  and says that models load. With `{ status: "error" }`, it shows the field's
  error line. If you pass `onRetry`, "Try again" appears in the label line.
- **The first picture.** Read the models on the server with `peopleAiModels`
  from `@k2b/cloud/ai`, then pass them as the initial data. The server's first
  picture then shows the saved choice in a ready field. Use the loading state
  only while the browser fetches models the server did not read.

## Suggest the next message

Interactive browser chats with the default tool source offer
`suggest_next_message({ text: string | null })` when the person's
`suggestNextMessage` preference is on (the default). Project composers,
local clients, routines, workflows and background runs do not load it. A
chat inside a Project is still an interactive chat.

The platform prompt includes **Suggestions → Next message** only while the
tool is loaded. It asks for one plain sentence in the person's language, at
most 120 characters, only when the answer ends with a question or offers an
obvious next step. `null` deliberately means no suggestion. Completed requests,
failures, refusals, blockers, pending question cards or approvals, thanks and
requests for brevity or no suggestions should produce none. A suggestion uses
only the person's messages and the visible answer, never unseen tool data.

The server rejects multiline text, more than 200 Unicode characters, URLs,
Markdown, mentions and text equal to the person's last message after Unicode,
case, punctuation and whitespace normalization. Rejected text means no
suggestion. The first closing call wins, including `null` or invalid text. An alone,
last call following answer text in the same model step ends the loop without
another model request. Other calls receive
`noted, call only alone after the answer` and the loop continues. Their arguments
are stored as `{ text: null }` and do not count as a suggestion. The call
never appears as a tool block.

The latest completed answer can carry the optional field
`suggestedNextMessage: { text: string; dismissedAt: string | null }` in the
conversation detail, message page, initial stream snapshot and completed-turn
stream event. Only the person who triggered the run receives it. A newer
message or turn, an error, stop, redirect, queued message, pending approval or
question hides it. Reloading preserves both the suggestion and its dismissal.
Model history, exported answer text, title enrichment, search and notifications
exclude this field.

Dismiss it with
`DELETE /api/ai/conversations/:conversationId/messages/:messageId/suggested-next-message`,
using public chat and message IDs. The route checks conversation access and the
trigger person's identity, sets `dismissedAt` once and returns
`{ dismissed: true }`. Repeating it is safe. Keep a dismissed suggestion hidden.
Use `GET /api/ai/prefs` and `PUT /api/ai/prefs` with
`{ suggestNextMessage: false }` to turn generation off. No additional provider
or model request is made for a suggestion.

## Attach Cloud resources

Treat a Cloud resource like another composer attachment: keep its structured
`ref`, plus optional `title`, `icon`, and root-relative `href` presentation
metadata. `aiComposerSendInput()` preserves that data for the conversation
draft, and sent messages render it as an attachment chip. A supplied `href`
links the chip back to the owning application.

Assistant also links every Cloud resource it mentions in an answer when the
resource result or supplied context provides an exact open or edit URL. It
never constructs a Cloud resource URL from an ID.

A scheme-less answer link starting with `app/` or `open/` opens as the
root-relative Cloud path (`/app/...`, `/open/...`), so a dropped leading slash
still opens the resource; other links stay as written.

The attachment does not copy resource contents into the draft and does not
grant access. The model receives only the resource reference and presentation
metadata, and must read the resource through the owning application's
authorized capability. Attachment metadata and resource data returned by that
capability remain untrusted context. Editing or retrying a user message
preserves the resource attachment while copy actions expose only the visible
user text. Retrying a message while its turn waits for an approval or another
user action aborts that pending turn and replaces the conversation branch.

Files dropped anywhere on the workspace main area around `ChatComposer`, not
only on the composer, attach to the message; the overlay says so while files
are dragged over the window. The composer accepts files and screenshots from
paste through the same bounded attachment pipeline as selection and drop. Short text
keeps native textarea paste behavior. A paste of at least 8,000 characters, or
one that would exceed the 20,000-character message limit, becomes a normal
`text/plain` conversation file with a unique internal `pasted-<short-id>.txt`
name. The composer presents these files as **Pasted text** instead of exposing
that storage name. Bounded text files expose **Show in text field** and remain
recoverable after draft autosave or reload. Resource-aware
paste accepts only the versioned clipboard payload for the canonical Cloud URL
derived from the configured `app.url`; it then resolves the current capability
reader and authorization before attaching the resource.

A turn can attach up to 16 files or Cloud resources. The composer keeps them
on one horizontal row and scrolls that row instead of growing into multiple
attachment rows. Repeated same-named uploads receive distinct durable paths.

To let **Attach files** take files from other Cloud applications as well, pass
[`chooseFiles`](/en/docs/platform/file-providers) as `fileSelection.choose`
with `maxTotalBytes: aiComposerChooseMaxBytes(attachments.length)`. Files from an
application are read into the browser before `readAiComposerFiles` checks
them; that budget keeps them within the draft's free slots, at most 50 MiB
each. It is `0` when the draft is full: say so instead of opening the chooser.

`Chat.Composer` submits a draft entered during an active response as `steer` by
default. Set `runningSubmitIntent="queue"` when the application owns a local or
durable follow-up queue, then handle the `queue` intent in `onSubmit`. The
shared composer only reports intent; queue ordering, persistence, delivery,
editing, and deletion remain application policy.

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
   end on the right edge of the person's messages. Finished, its meta names the
   steps and what did not go through, such as "6 steps · 1 failed", with a
   failure in red and "unclear" or "without access" in the warning colour; on
   phones the plain count gives way beside such a status. The work time stands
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
   says nothing there. Its details, such as the result, the reason and its
   consequence, or the whole text of a note, stand in a card behind its ⓘ; the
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
   shows the table here and its receipt in place 4. A chart draws in full with
   its first frame, at a fixed height, with its title, a Diagram/Table switch,
   and Copy data; the table scrolls inside the same height, so neither the
   finished call nor the switch moves anything. While the model still writes a
   chart's arguments, the work line says it prepares a chart. Text output of
   `cld assistant`, interactive or not, prints chart data tables (one per chart
   for a group) and a card's title and value instead. Series legends wrap below
   the chart inside its fixed viewport: 18rem for ordinary charts, 8rem for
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
   every row. A column's `priority` hides it on a narrow table, and each row's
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

Needs improvement, Response details, Continue in a new chat and Edit and try
again open Cloud's dialogs. A host built with `@k2b/ui/v2` passes
`messageDialogs: aiMessageDialogs` from `@k2b/cloud/ai/v2` in `AiChatActions`,
and they open as v2 dialogs; their code loads with the first press. A dialog that
sends keeps its words when sending fails, says why, and tries again with its main
action; it closes once it sent and gives the focus back to the action that opened
it. Without `messageDialogs`, Cloud's v1 dialogs open.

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

When the failed turn is the chat's newest, no turn runs, and a new turn can
finish the work, the notice offers **Continue**. Supply
`AiChatActions.onContinueTurn(message)` and send `message`, a visible request
in the reader's language to pick up where the turn stopped, through your
normal send path. The person then sees what was asked, and the next turn sees
the failed turn's finished steps. A call the failed turn left open reaches the
model as not returned, so it checks the call's effect instead of repeating it
blindly. A full context, a used-up usage limit, or lost access would fail the
next turn the same way; their notices name the next step instead of offering
**Continue**. Without `onContinueTurn` the notice shows only the reason; the
message menu's **Retry** stays available either way. When your send path goes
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

Assistant shows what a chat holds in the box **In this chat**: a small island
of about 300 px at the top right beside the chat, with at most ten rows of
28 px. Its head holds the title, a fixed place for **New · n**, and **Open as
tab**. Below come the three newest **Results** with their time or size (a view
file names what it shows instead, such as Chart or Table, with its sign), then
any further group the chat snapshot carries (`groups` on
`AssistantChatContextSnapshot`: each row a sign, a title, one state word in its
tone, and an optional ring when it waits for the viewer; at most three rows,
then **Show all**), then one line for **Sources** (Cloud items in their app's nouns where the
resource type names them, such as "3 Mails", then web pages and searches) and
one for **Context**. A
click on a row opens the thing as a tab beside the chat (files and apps) or
jumps to its message; pointing at a row shows exactly one action over its
fixed place (download for files, show in chat otherwise), never on touch. The
box keeps what someone reads while the pointer or focus is inside, and always
while it is open under its button or as a sheet; news raise **New · n** in its
head. What stopped in the chat and waits for the person (a routine that needs
attention, a failed app run) shows at the top of the tab **In this chat**, with
the same target as before. Empty, the box says what will appear; loading
shows rows of the same height; a failed load offers **Retry** and leaves the chat
untouched.

CSS decides where the box shows, so the server render is final: as the island
while the chat area is at least 56 rem wide and no workspace tab is open;
otherwise as a button **In this chat** in a head row above the timeline, so the
history scrolls below it and no message passes under it; it opens the same box
below it (Escape closes it). On phones the head row also names the chat, and
the button opens a bottom sheet as high as the box that leaves the chat
undimmed; Back or a tap beside it closes it. The former sidebar column, its
drawer, and the `assistant_context` cookie are gone.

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

## Explore places and routes

The built-in `map` tool presents verified places, routes, and tours directly in
chat. The shared turn renderer places the first map below the tool activity and
above the answer. Pins come from Core's Geo results. Web descriptions can cite
only sources already read in that conversation; they cannot supply pin locations.
Opening hours can be unknown. Stored provider times and attribution remain with
the results.

In the conversation the map is a still tile with a summary, such as
`86.4 km · 1 h 32 min · A → B → C → D`, `12 places`, or the state that needs
attention, such as **Which place did you mean?** or **Confirm costs**. The
tile is one button; it opens the full map in a dialog, on phones on the whole
screen with the list as a sheet. Back or **Close** returns to the tile. While
the dialog is open, the URL names the map, so a reload opens it again.

In the dialog, select a pin or a list row to show its information and a link
into the device's navigation app. Arrow keys, Home, and End move through the
list. The information keeps its place, including when an opening schedule or
description is missing.

Callers can attach a note, a source label with an optional generic symbol, and up
to three labeled links to each place or route stop. The map dialog shows them with
the selected place or stop, below its address and above its actions. Use
`describe` with `details`, `web`, or both, or pass stop `details` with `route`.
Each detail's `id` is a returned place mark or a stop ID; an ID that names both a
stop and a place mark is rejected. Notes allow 600 characters, source labels 120,
link labels 80, and link URLs 2,000. A map keeps details only for what it shows:
up to two groups of 20 places, five results to pick a stop from, and 26 route
stops (71 entries), so a live entry is never dropped for room. A new entry
replaces the whole earlier entry for that ID; send the ID alone to clear it.
Replacing places drops their details, a new route replaces all stop details even
where it reuses a stop ID, and changing a stop's address drops that stop's
details. External HTTP(S) links require a source already read in the
conversation and open in a new tab. Root-relative Cloud paths beginning with a
single `/` open in place without fetching and are not checked, so they should
name pages the person may open; dot segments and other link forms are rejected. These fields are caller-supplied
display information; the map has no application-specific knowledge.

Callers can attach a note, a source label with an optional generic symbol, and up
to three labeled links to each place or route stop. The selected place shows these
details; route legs show the destination stop's note below its label. Use
`describe` with `details`, `web`, or both, or pass stop `details` with `route`.
Each detail's `id` is a returned place mark or a stop ID; an ID that names both a
stop and a place mark is rejected. Notes allow 600 characters, source labels 120,
link labels 80, and link URLs 2,000. A map keeps details only for what it shows:
up to two groups of 20 places, five results to pick a stop from, and 26 route
stops (71 entries), so a live entry is never dropped for room. A new entry
replaces the whole earlier entry for that ID; send the ID alone to clear it.
Replacing places drops their details, a new route replaces all stop details even
where it reuses a stop ID, and changing a stop's address drops that stop's
details. External HTTP(S) links require a source already read in the
conversation and open in a new tab. Root-relative Cloud paths beginning with a
single `/` open in place without fetching and are not checked, so they should
name pages the person may open; dot segments and other link forms are rejected. These fields are caller-supplied
display information; the map has no application-specific knowledge.

Follow-up searches reuse `mapId` and the current revision. A second group uses
letters and a second color on the original map; later searches replace that
secondary group. Earlier questions and answers remain. The follow-up answer
includes **Jump to map**, which moves to the original tile. Reloading resolves
that original result from the saved map rather than restoring the old search.

**Route here** accepts a starting address or a location the person explicitly
shares with their browser. Denying location access leaves the address option
available. Without a connection, **Route here** says why it is unavailable and
the navigation link still works. Route stops have letters, and each stop's row
shows the distance and duration of the leg that reaches it. An ambiguous
address lists up to five server candidates before route calculation continues.

The dialog's **More actions** menu holds **Insert stop**, **Optimize stop
order**, **Options**, and **Eat along the route**, one at a time: while a form,
results to choose from, a proposal, a question, or a recovery is open, the menu
waits. Inserting a stop, optimizing the order, and changing options produce a
calculated proposal, shown as a dashed line and a `+` pin for a new stop; each
stop's row shows the proposed leg that reaches it and marks changed legs. The
map keeps the original route until the person accepts it. **Discard**
preserves the route; an accepted change has a timestamp and **Undo**. Options
can apply to the entire tour or one leg. **Eat along the route** lists places
near the route; it uses the saved route and an explicit kilometer window. The search form accepts an optional place name
alongside the category controls; the provider searches for that name within
the selected category and route corridor. Navigation opens the destination in
an external navigation app; Cloud does not provide live turn-by-turn
navigation.

Maps in chat are no longer saved to a notebook from the map. Maps saved that
way earlier stay in their notes and keep showing there.

A missing Geo configuration or exhausted allowance shows a short explanation
without starting a map or provider query. Budget messages include their reset
time. Only administrators receive settings links. Other failures retain the
conversation and saved results with a retry action. `GEO_COST_OVERRUN` records
actual usage and stops later paid work. The map shows charged and unresolved
credits; only an explicit click on **Continue calculation** can resume that map.
The model cannot retry it or start further paid map work in that turn. A later
user turn may request another map. Core reserves the whole chain using straight-line
distance times 2; there is no selectable kilometre allowance. This estimate is
not a guaranteed ceiling on the provider invoice. Budget refusals show required,
available and missing credits when the service supplies them. If unresolved
addresses make the reservation too large, **Change stop** offers address
suggestions. Selecting one keeps its coordinates even if the next calculation
still needs a smaller reservation. Resolve the remaining stops the same way;
editing a selected address clears its old coordinates. Suggestions consume the
same Core budget, so recovery requires credits to remain available.

Map reads and changes check the conversation's current owner. Writes
also check the saved revision before provider work. A conflict offers the current
state instead of overwriting it. A fork receives independent copies of the maps
in its copied history. The server and browser use the same saved snapshot;
tool/model transport uses compact references without route geometry.

## Handle frontend tools

Pass approval, outcome-check, frontend-tool, retry, continue, fork, message-feedback, and file
handlers through `AiChatActionsProvider`. Rich Cloud blocks remain Cloud-owned JSX inside the
generic timeline.

Applications hosting code-triggered approvals can render the same public
`AiTurnBlockView` from `@k2b/cloud/ai/ui`, inside `AiChatActionsProvider`.
Provide an active tool block in `awaiting_approval` state with its stored `review`
and pending approval metadata. Route `onApproval` back to the
permission-aware server operation. This renderer does not authorize execution:
the server must correlate the request to its user and resource, enforce current
permissions, and reject changed or already-resolved requests. Repeat the review
in the locale the person reviewed in when you compare it: switching the language
before approving does not change the consequence. Use this shared view in a chat
or app dialog rather than inventing another approval interaction.

Assistant messages may expose helpful and needs-improvement actions. Positive
feedback saves immediately. Negative feedback collects one or more stable
reason codes or an optional short comment in a shared prompt. The rating is
private owner metadata: it is not sent back to the model and does not alter the
conversation transcript.

The controller claims each call once, runs the handler, and sends the result
back to the turn. Once the server accepts it, the call shows as finished, like
an answered approval, before the stream confirms it. Show interaction tools
only when the relevant application view is present. After the server accepts a survey answer, replace the form
with a normal user message: show each question as small context above its answer. Use option
labels for choices and retain free-text line breaks. These messages stay in
chronological order between the assistant's outputs, remain visible outside
the work line, and render the same way after reloading the conversation.
The answer remains a tool result in storage and in the model protocol; the
presentation does not create another user turn or expose message retry/edit
controls for that answer.

Keep the assistant's progress indicator after an accepted answer while it
continues. Pending or failed submissions retain their interaction state; never
flash the empty form again between acceptance and the next stream event.
Accepted frontend-tool and approval actions must not regress when a stale live
event still contains the pending block.

The built-in long-form text interaction presents every draft in the existing
`@k2b/ui` `MarkdownEditor`; plain text remains valid Markdown source. Its
unsubmitted value is deliberately component-local: reload may discard edits
and restore the model's original draft. The user can accept the edited source
or send a separate change request so the model can return a replacement draft.
Do not add a second draft persistence layer to the chat controller. Show the
submitted source or feedback in a bounded disclosure without treating either
result as authorization for a later domain write.

Server tools remain the default for domain access.

See [Observability](/en/docs/operations/observability#operate-ai-workloads) for
runtime monitoring and production checks.

## Advertise connected client tools

Every turn with the default tool source offers server-run `code_run`,
`code_inspect`, `code_stop` and `code_export`, including detached CLI turns. They use Assistant's runner host and need no connected client.

Expanded Code run steps describe the work and its outcome in words. They do
not display the module, raw output, or diagnostic logs. Public chat history,
pending actions, and live snapshots omit Code source fields, including the
`code_run` input's `code`, `code_write` content, project source maps, SDK
declarations, source rows and raw diagnostic messages in Code tool results.
Diagnostic codes and worded summaries remain available. Execution and model
continuation retain the original arguments and results. An approval inside a
run names the target application from its stored approval and uses that
application's catalog in the turn's request language. The administrator's
dedicated Code approval review keeps its source field.

Studio authoring, HTML checks, app opening, actions and HTML presentations are
not advertised in chat. Lasting Code's `code_read`, `code_write` and
`code_check` accept Code inputs only.

Only tools a client must execute wait for that client. Register matching
`frontendTools` and `clientToolIds` with `createAiChatController`. Chat
`code_secret` needs the trusted web UI; CLI and unattended turns can use existing
chat secrets but do not offer secret entry. Local CLI tools also need a
client that declares and handles them; see
[local client tools](/en/docs/ai/tools-and-approvals#run-an-optional-tool-in-a-local-cli).

Unknown client tool names are ignored. Turn and draft submissions accept at
most 64 distinct names, each 1 to 64 ASCII letters, digits, underscores or
hyphens. Duplicates, excessive counts and malformed names are rejected.

Handlers receive `name`, `args`, `callId`, `turnId`, and `conversationId`. Capture
that conversation identity for asynchronous work instead of using whichever
chat is active when the work finishes. The controller submits the result to the
originating conversation. Return JSON-compatible, bounded results.

The `code_*` tools each have a flat input schema and are deferred: the agent
must call `load_tools` before using one. When a turn does not offer a
client-run tool, `load_tools` reports it with the reason `not_offered_in_turn`.
`createCloudAiCodeTools` supplies their definitions
through the AI runtime tool exports. `CODE_RUNTIME_TOOL_NAMES`,
`parseCodeToolInput`, and the internal `CodeRuntimeInput` envelope are exported
from `@k2b/cloud/ai/browser` and `@k2b/cloud/ai` for host integrations. A host
returns a call that did not complete as `CodeToolFailure`
(`{failed: true, error, guidance?}`, from `@k2b/cloud/ai/browser`); server-run
code tools report it to the model as a tool error.

`code_run` accepts inline JavaScript/TypeScript `code` and optional current-chat
`inputPaths`, and returns a run ID and compact state. Saved Studio `id`,
`version`, and `resourceId` contexts are unavailable on this chat path.
Runs execute in the Code runner (workerd), with the person's turn approvals.
Scheduled chat routines are retired; rebuild timed work as reviewed personal Code. Studio RSQL database
grants and app storage are unavailable; use application capabilities and
chat/Project file tools. `code_secret` offers trusted private entry as a Secret card in the chat
UI; it does not start a browser execution host.
See [One-off chat jobs](/en/docs/platform/code-runs#one-off-chat-jobs) for limits:
the runner's deadline includes approval waits and its bridge limits also
apply to selected files and exports.
`code_run` and `code_inspect` also return `views`: paths and chart, group, table, stats, details or explorer
summaries without values. Present each view with `present({path})`.
`code_inspect` returns status, progress, logs, output and captured files, and can
wait for background work with `waitMs`.
`code_export` copies a captured file into the originating chat.

### Chat code execution

Assistant owns the chat host and persists call ownership, results and ordered
approvals. One-off scripts execute on the Code runner. Closing the browser tab
does not stop a run; a lost host is never replayed. `code_secret` asks for a
value with a Secret card in the web conversation. Native views and exported files remain chat
files. For lasting Code, use the Code tools and [Code authoring](/en/docs/platform/gustav-code-tools).

If a Capability Action or its reviewed consequence changes while the person is
asked, for example because the app was updated, nothing runs and no refusal is
recorded. The run asks once more. The new card gives as its reason that the app
changed the Action, so the person approves the current version. If it changes
again during that second question, the run ends with a sentence that nothing has
run and the person can start it again. Remembered approvals stay valid.

Studio apps, HTML checks and presentations, machine execution, and the direct
`cld assistant code` commands are retired. See [Studio retirement](/en/docs/operations/studio-retirement).


### Delegated work finishes in its source chat

When Gustav writes to another chat with `ai.chat.send`, the source chat gets a
permanent activity when that target turn completes, fails or is stopped. It uses
`Chat.Activity`, with **View result** opening the target answer through its
`conversation` and `message` URL parameters. Assistant loads older history when
needed and focuses the answer. Reload and Back preserve that destination.

This activity starts no turn, leaves the person's draft and focus alone, and is
excluded from model context. It does not split an answer already being written.
The target message keeps its existing **From chat …** source chip. A target the
viewer can no longer open has no title or result link in the activity.

### Historical routine results

Old routine messages remain readable in the chat. They have no run, resume or repair control. Run logs are retained as an operator-readable archive; see [Routines became Code](/en/docs/operations/routines-to-code).

### Open chat content beside the conversation

The context panel opens files, images, native views, sources and Project
knowledge beside the conversation. Tabs keep their state when switching.
External references open separately. On small screens, the chat header's Open
menu provides the same entries. Closing a dirty text editor asks before
discarding edits.


### Working plan and chat context

Assistant shows the current working plan above its composer. The collapsible
list uses the portable, controlled `Chat.Tasks` component from `@k2b/ui`.
Applications supply items, disclosure state, localized labels and progress text.
A progress ring and the count sit in the header at the composer; the list opens
upwards with a check for completed work, a turning ring on a white highlight for
the current step, a circle for open work, and a struck-through cross for
cancelled work. Symbols and status words provide the same information without
color. Cancelled tasks are counted separately. The current step remains visible after stopping; it is
only described as in progress while its turn is actually running.

Compact context entries use one line and consistent icon alignment. Working
files include the latest one-off script runs and their full count. The chat
workspace opens files, sources and knowledge; it does not mount Studio app or
routine tabs. Scheduled chat routines are retired; historical results remain readable.



A `code_secret` request is a Secret card at its place in the conversation, not
a dialog. The card names the secret in its question ("Enter API?", or
"Replace API?" when the name already holds a value), lists its facts on the
surface colour, and offers one password field with an eye, **Save securely** or
**Replace**, and a quiet **Decline** or **Keep**. For a chat secret the facts
say that it stays only for this person in this chat and which HTTPS host
receives it. For an automation (`target`) they name the automation, the host
and path it goes to from approved versions, and **Stored on … by …** when a
value exists. A deleted value asks for entry again. Replacing an automation's
secret changes only its value: when Gustav asks for another destination than
the stored one, the card names the stored destination with **Goes to …, as
before; set up another destination in the automation**, and Gustav's result
says that the destination stayed.

Every state changes words in fixed cells only: the line under the field, the
labels of both answers, and the field's edge. Saving shows **Saving …** and
locks the card; an empty field, characters the destination cannot take, or a
value that is too long marks the field and returns the focus there; a failed
save keeps the value in the field and offers **Try again**; no answer from Cloud
says the value may be saved and **Try again** reads the metadata first; a
name or destination that someone else changed meanwhile shows the current
destination and the one shown before, then **Replace** or **Replace anyway**. A window that does not hold the request shows the card
locked with **Open in another window**. The card loads on demand when a request
arrives, so the first JavaScript of a chat stays small.

When the request ends, the card becomes one line in the history: **Secret API
saved** (also after a replacement), **declined**, **not saved** with the reason
Cloud gave (an expired sign-in, or no longer allowed to edit the automation or
write in the chat), **Secret API: Cloud did not answer, so it may be saved**
when the window's lease ended while the save was on its way, or **Request for
secret API no longer open** after the window's two-minute lease ran out. An answer given in the card moves the focus to that line. The
line is rebuilt from the stored `{ configured, name }` or one fixed failure
sentence (`CODE_SECRET_ERRORS`), so it reads the same after a reload and never
contains the value. A line that names the automation gets its title from the
page's request, read through `core.code.read` with the reader's rights, so the
server and the first browser frame show the same title; a chat opened without a
reload reads it once. The line says "the automation" only when Core answers that
the automation is gone or no longer readable. A call that never showed a card, such as when the person
may not edit the automation, shows no line; Gustav says why in his answer.

Open secret requests join **Waiting for you** as **Enter secret: API** with
their tool-block anchor, and **Waiting for you** lists them under **Secrets**.
Selecting one opens the conversation at its card. Only the window that holds the
request moves the focus into the field; any other window lands on the card's
question, which says where to answer. Completion removes the waiting entry.

A host draws the card through `renderSecretRequest` in `AiChatActions`; without
it the request stays a waiting step and its outcome an ordinary receipt. The
Assistant workspace and the Cloud app on a phone both show it.

Secrets management uses a list with an empty-state action. Adding or replacing
a secret from this management list opens a separate dialog. Validation errors appear at their fields;
network errors and revision conflicts remain explicit. A Bearer preset supplies
the exact `Bearer ` prefix. API-key and custom-header modes remain available.
The target is an HTTPS origin: URL paths and query parameters do not narrow the
secret's destination. Only metadata is returned when listing or replacing;
existing secret values are never loaded into the browser.

Completed working plans hide automatically once every task is completed or cancelled.
A checklist action beside context usage reopens or hides the saved plan. New open
tasks restore the plan automatically; switching chats resets the disclosure.

## Select commands and inline context

Assistant recognizes `/` at a word boundary anywhere in the composer. **+**
opens the same list with a search field on top, including on phones. Its
sections stay in this order: **Recent**, **Insert**, **Skills**, **Files in this
chat**, **This chat**, **Open in apps** (German: **Zuletzt** and
**In Apps öffnen**).
Files appear when searching or narrowing to files. Type a name, or narrow by
typing one of these words followed by a space:

| List | German and English words |
| --- | --- |
| Skills | `skill`, `skills` |
| Files in this chat | `datei`, `dateien`, `file`, `files` |
| Projects | `projekt`, `projekte`, `project`, `projects` |
| Models | `model`, `models`, `modell`, `modelle` |

**Open in apps** lists Commands that accept an empty input from other apps in
your navigation. Choosing one saves this chat's draft with its references and
attachments, then opens the app with a return link to the chat. A new or project
composer creates the chat before saving. The target app decides whether to use
the return link; returning restores the saved draft.

While the catalog loads, placeholders stay at the end of the list. If loading
fails, choose **Try again**. A save conflict or failure opens nothing and gives
the reason in the composer status line. If the app cannot be reached, the menu
stays open with an explanation on the row; choosing it again retries. After the
page changes, the target app shows its own errors and checks access.

The full words also list their category without a trailing space, including
`/project` and `/projekt` for Projects.

For example, `/skill invoice` searches Skills. Exact words win; from three
letters, the shortest completion wins when unique. Move with the arrow keys
and choose with plain Enter or Tab. Tab on a narrowing row writes its word;
Enter runs its action, or narrows if it only offers a list. Shift+Enter adds a
line, Shift+Tab moves focus back, and Ctrl/⌘+Enter sends. Escape closes the menu
for this `/`, even if you keep typing. `/ ` opens nothing, so `50 / 2` stays
arithmetic. An unmatched search shows its query; adding a space closes the menu
and leaves the text. URLs, paths, and code remain text.

Suggestions temporarily replace the task list; closing restores it and its open
state. Matching previous results stay visible while the next search loads.
Switching lists clears previous results. Screen readers announce the number
of suggestions once the search settles.

**Insert** (**Einfügen**) starts with **Insert from Cloud** and **Attach file**.
Choose **+**, then **Attach file** to use the device and app file selection.
**Insert from Cloud** (**Aus Cloud einfügen**) inserts a reference into the text
at the caret stored when **+** was pressed. It replaces the former resource
attachment from the **+** menu; the model receives the same resource.
A space separates the reference from a preceding word. Search tags such as
Notes appear here only while typing. In German, `/notiz q3` narrows
the list to **Notizen aus Notebooks**; Enter opens Notes in the resource picker
with `q3` already entered. The retired Studio `/app` scope is no longer offered.

Cloud searches end with **Search Cloud for “…”**, or the corresponding search
row for a tag scope. An unmatched `/xylo` shows **Nothing found for “xylo”** and
that Cloud search row. The picker previews resources you can read. Choosing one
inserts its name as a reference where `/…` was; Ctrl/⌘+Z restores the token in
one step. Escape in the picker keeps `/…` and returns focus to the composer.
From **+**, cancelling the picker restores the stored caret or selection.
Escape, **+** again, Back on a phone, or a press outside closes the list;
an outside press with any pointer type does not activate what lies beneath it.
**Search this chat** is a row in **This chat** in the same list.
References remain available while a response runs. File attachment waits for
the response to finish. Cloud insert rows explain when the message has reached its
16-item limit, counting attachments and inline references together. If the
message fills up while the picker is open, the choice is not inserted, `/…`
stays, and the composer shows the limit.

**Recent** (**Zuletzt**) leads the list before you type. It shows up to four
references you sent in your own Assistant messages, the ones you sent most
often first, then the most recent. Each row names the item and one line with its
kind and place, such as **Note · Sales**. Choosing one inserts the reference
like any insert row. While you type, **Recent** is gone: matching recent
references come first in **Insert**, recent Skills first in **Skills**, and
`/notiz q3` lists matching recent notes above the row that searches Notes. Each
entry appears once, so a Skill under **Recent** is not repeated under
**Skills**. Without history, the list starts with **Insert**.

The server checks each reference before it names it: up to eight of your
latest different references are read again by their app as you, and anything
you can no longer read, or whose app does not answer in time, is left out.
Routine runs and messages from other chats do not count. Recent loads once
when the composer appears. If you type `/` before it arrives, or the load
fails, that list opens without **Recent** and nothing is added while it is
open; the next `/` shows it, or asks again after a failure. A failed load shows
no error, because nothing in the list depends on it. Actions are never sorted
by your use. See
[AI resources and access](/en/docs/ai/resources-and-access#recently-sent-references).

The Skills overview shows the first four enabled Skills. If there are more,
**All N Skills** narrows to the full Skill list with Enter or Tab. If the Skill
list fails to load, **Skills could not be loaded** with **Try again** takes the
place of the Skills; the other sections stay. Choosing it loads the list again.

The **This chat** entries are **Choose model**, **Assign to project**,
**Compact chat**, **Fork chat**, **Search this chat**, and **New chat**.
Choose model opens the composer's model menu. Type `/model ` or `/modell ` to
list models directly; a check marks the current model. Choosing another model
applies it to this chat and confirms the choice. You can change models once the
current response finishes. While you record a dictation, Choose model lists the
models instead of opening the menu. Assign to project opens the Project list.
The names `/compact`, `/fork`, and `/new` still find those actions. Compact chat
summarizes older history to free up room. Fork chat starts from the latest
assistant response and brings your draft along. New chat starts empty and keeps
the previous chat in the list. Search this chat opens search scoped to this
chat's messages and files. It is absent from the overview for an empty chat;
searching for it explains why it is unavailable. Compact and Fork are absent
from the overview until their prerequisites are met; searching finds them with
a reason. While a response runs, they remain visible with a waiting reason. An unavailable command explains why. Selecting
it leaves the menu open. Cancelling a command keeps `/…` in your unchanged
draft; failures restore it too and show a message above the composer until the
next edit or command.
Commands preserve the surrounding draft. Skills and files insert
highlighted references. Editing a reference's
label turns it into ordinary text; undo restores its identity. Saving and
reopening a draft preserves references, including versioned conversation files.
Project file references name a read-only path in the current Project.

Selecting a Project permanently assigns a previously unassigned chat. Future
turns use that Project's instructions and files. Once the chat belongs to a
Project, assignment leaves the overview. Searching for it explains the existing assignment; the narrowed Project list also shows
why another Project cannot be chosen. A stale selection cannot replace an existing
assignment, and assignment waits until active and queued work has finished.

Projects can explicitly link Skills. Current members inherit read/use access,
so linked Skills appear in their normal catalog and search results. Content
loads only when needed, and personal disabled-Skill preferences still apply.
Links require Manage on both resources when created; they persist if the creator
later loses those rights. Revoking membership or removing a link removes inherited
access, including mounted Skill files, while direct grants remain. Project links
never grant Skill editing or access to Apps mentioned by a Skill.

An explicitly attached Skill is loaded on the server for that turn, using the
same permission checks and pinned revision as `load_skill`. Reference files are
still read on demand. A restricted tool scope or revoked Skill produces an
error; the runtime does not silently ignore the selection. Mentioning an app
never executes it or grants access.

`Chat.Composer` accepts controlled `mentions` and `onMentionsChange`, asynchronous
`searchCommands(query, signal, { scope })`, and an `accessory` for the shared task surface.
Application authors define fixed sections with `commandSections` and assign
rows through `section`. Define narrowing words with `commandScopes` and give
a row a `scope` to let Tab write its first word. Resolved scopes send only the
remaining search text and the scope id to the callback. Use `hiddenUntilSearch`
with `reason` for commands that do not apply, `keywords` for alternate names,
and `app` for a searchable application name. Titles and one description or
reason wrap without truncation; title matches appear in bold. See the
[Chat component](/en/ui/ai/chat#commands-and-file-selection) for ranking and
loading rules.
Set `draftKey` to the conversation or draft identity to isolate undo history.
A command can supply an action or a `mention` containing a `ChatAttachment`;
its payload stays application-owned. Mention offsets use the untrimmed text's
UTF-16 positions. Use `aiComposerDraft()` to restore an ordered server draft and
`aiComposerSendInput()` to preserve it when saving or sending. Hosts allowing
context during an active response must handle the `queue` intent; steering
continues to accept text only.
