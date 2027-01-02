---
title: Chat interface
navTitle: Chat interface
section: AI
order: 1070
description: Present conversation state, tools, approvals, and failures with the shared chat controller and components.
tags: [ai, ui, solidjs]
updated: 2027-01-01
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

The controller holds the text in the input of the person who looks at the page:

- `initialDraft` is the text that the page brought along. Without it, call `loadDraft(id)`.
- `draft()` and `draftOf(id)` return what the page has read, or `null`.
- `loadDraft(id)` reads it again, for example after an update on the `draft` channel.
- `knowDraft(id, draft)` takes over a draft that another request answered.
- `send` and `queueMessage` with `besideDraft: true` send a message that is not the text in
  the input, such as **Continue**. The draft stays as it is.
- `sendKey` names the message. If you keep a message for another attempt, for example over a
  reload, store it with a key before you send, and pass the same `sendKey` each time. Then it
  arrives once. Remove your copy only when `send` or `queueMessage` returned `true`.
- A file that is still to be uploaded does not hold back the words: the controller stores the
  text in the draft first, and then the text with the file.
- `uploadFile(id, file, onProgress)` uploads a file into the draft before the person sends, and
  answers its `AiDraftUpload`. Later calls with the same `File` answer the same upload, so
  `send` does not upload it again. `draftFileUrl(id, uploadId)` is the address of its bytes.
- The option `uploadFile` of the controller replaces the request of the upload, for example to
  report the progress. A request with `fetch` cannot report it.
- `hasArrived(id, key)` asks the server for that key. `false` can also mean that nobody could ask.

The text belongs to this person alone; see
[the draft belongs to the person who writes it](/en/docs/ai/chat-runtime-and-streaming#the-draft-belongs-to-the-person-who-writes-it).
When two tabs or devices wrote different texts, show both and let the person decide, as the
Assistant does. The same text on both sides is no conflict.

After a lost turn response, `uncertainSubmissions()` maps conversation IDs to
the keys of their messages. Those conversations reject further
saves and sends until resolved. `reconcileSubmission(id)` asks the server for
the key; `retrySubmission(id)` first asks, then deliberately sends the same
message again if it is still unknown. Neither operation saves a new draft.
They return `accepted`, `unknown`, or `none`. `retrySubmission` also returns `refused`
when another device has stored a newer text, so this message was never sent. For the active
conversation, acceptance also waits for its post-submission draft to load; a failed refresh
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
stream, lets go of everything in the chat, and shows, in the page's language,
why the chat cannot continue, instead of reconnecting. `ended()` tells a page
to show this reason in the place of the chat, and `hasEnded(id)` says the same of
any chat of the page, such as one that still has a recording or a file under way.
`refreshActiveConversation()` does the same and resolves `false` when the chat is
gone, so a caller does not retry it; an answer that a newer refresh or opening of a chat overtook changes nothing.
Opening a chat that is gone shows the same reason. Reopening or refreshing the
chat, or acting in it, subscribes again; the error clears once the new stream
connects.

For microphone input shared across applications, use the browser
[Live dictation source](/en/docs/ai/live-dictation). It supplies append-only text
events; the host owns insertion and draft persistence. Its server availability
helper lets SSR decide whether to render a microphone.

Lists, Sources, files, and the person's own recordings refresh through
[AI live updates](/en/docs/ai/chat-runtime-and-streaming#ai-live-updates)
on `/api/ai/live`, not through the conversation stream.

### Keep a target with its draft

`Chat.Composer` calls `onValueChange("", "submit")` before `onSubmit`
and marks a restored value with `"restore"` after a refusal. Ordinary
edits have no second argument. Keep draft-bound context across a temporary
clear and release it after acceptance or when the person clears the text.

## Set a model outside the composer

A model setting outside the chat, such as the default model of your
application, uses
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

After an interactive browser chat finishes, Cloud can suggest a reply in
the empty composer. It requires the default
tool source and the person's `suggestNextMessage` preference (on by default).
Local clients, routines, workflows and background runs skip this step.

The Light class (`fast`) receives the person's last words and the visible
answer. It can return one plain sentence of up to 120 characters in the
person's language when the answer asks a question or offers an obvious next
step. It can also return `null`. The prompt asks it to skip completed requests,
failures, refusals, blockers, pending questions or approvals, thanks and
requests for brevity or no suggestions.

Cloud rejects multiline text, more than 200 Unicode characters, URLs,
Markdown, mentions and repetitions of the person's last message after
Unicode, case, punctuation and whitespace normalization.

The latest completed answer can carry the optional field
`suggestedNextMessage: { text: string; dismissedAt: string | null }` in the
conversation detail, message page and initial stream snapshot. After
`turn_finished`, a live `next_message` event carries the public `messageId`
and `suggestion` with that same shape. Apply it only to the last answer of
an idle chat. Never overwrite a draft or restore a dismissed suggestion.
Only the person who triggered the run receives it. A newer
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
`{ suggestNextMessage: false }` to turn generation off. See the
[model and budget rules](/en/docs/operations/ai-next-message).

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

Upload a file as soon as the person attaches it. Then it is on all of their devices, and it is
[a file of the draft](/en/docs/ai/chat-runtime-and-streaming#the-files-of-a-draft) until they
send. `aiUploadAttachment(upload)` makes the attachment of the composer from the finished
upload. `aiChatAttachments(attachments, { uploadUrl })` shows its picture from the address that
`uploadUrl(id)` returns. With `onShowText`, pass the `locale` of the reader for the label of the
button. `aiComposerUploads()` and `aiComposerImageBytes()` read the files and
the size of the images from the attachments. Show the progress of a running upload, and offer
**Upload again** when it failed.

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

See [Show meaningful states](/en/docs/ai/chat-interface-states#show-meaningful-states).

### Four places per turn

See [Four places per turn](/en/docs/ai/chat-interface-states#four-places-per-turn).

### Sources

See [Sources](/en/docs/ai/chat-interface-states#sources).

### Failed turns

See [Failed turns](/en/docs/ai/chat-interface-states#failed-turns).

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

The code of the map loads with the first map in a chat. Until it is there, a map
that the server drew keeps its tile, and a new map holds its place with a short
line. When the code cannot load, the tile stays readable, and a message offers to
reload the page.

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
chat file tools. `code_secret` offers trusted private entry as a Secret card in the chat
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

Use the information button or **In this chat** in the chat menu to open
recent results, files and sources. The panel floats beside the conversation
or opens as a sheet on small screens. Open a file in place for a preview.
**Open large** opens it in the workspace. Closing a text editor with unsaved
changes asks before discarding them. External references open separately.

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
| Models | `model`, `models`, `modell`, `modelle` |

**Open in apps** lists Commands that accept an empty input from other apps in
your navigation. Choosing one saves this chat's draft with its references and
attachments, then opens the app with a return link to the chat. A new-chat
composer creates the chat before saving. The target app decides whether to use
the return link; returning restores the saved draft.

While the catalog loads, placeholders stay at the end of the list. If loading
fails, choose **Try again**. A save conflict or failure opens nothing and gives
the reason in the composer status line. If the app cannot be reached, the menu
stays open with an explanation on the row; choosing it again retries. After the
page changes, the target app shows its own errors and checks access.

The full words also list their category without a trailing space.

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

The **This chat** entries are **Choose model**, **Compact chat**, **Fork chat**, **Search this chat**, and **New chat**.
Choose model opens the composer's model menu. Type `/model ` or `/modell ` to
list models directly; a check marks the current model. Choosing another model
applies it to this chat and confirms the choice. You can change models once the
current response finishes. While you record a dictation, Choose model lists the
models instead of opening the menu.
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
