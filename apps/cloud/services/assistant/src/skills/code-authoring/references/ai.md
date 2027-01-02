# AI in Code

Three Core operations bring AI into Code. Discover their generated handles with
`code_sdk`; the app-wide ones are on `core`.

| Need | Operation | Kind | Who can use it |
| --- | --- | --- | --- |
| Summary, draft text, extracted fields | `core.ai.generate` | Query, AI | all Code |
| Category, yes/no or score with probabilities | `core.ai.decide` | Query, AI | all Code |
| Write to the owner’s Gustav chat and receive an answer | `core.ai.chat(chatId).send` | Action, AI | personal Code |

Without Action tools, AI calls change no domain records. Saving, tagging or
drafting requires an Action with its own access check. Model output can be wrong: validate it and choose
thresholds for the cost of a mistake.

## Who pays and what limits apply

- Personal Code uses its person's model access and AI allowance.
  Mailbox Code uses its service account, which needs its own model access and,
  when quotas are on, its own allowance.
- A version that uses AI is classified **AI**: by default a Cloud
  administrator approves the version before it can run.
- A generation or decision checks the attempt, Code, and owner balances.
  Each defaults to one installation accounting unit. The Code and owner
  limits reset daily. An admitted request can use more than the remaining
  balance. Parallel requests can finish. At the limit the next request
  returns `code_ai_budget_limit`, `code_ai_daily_budget_limit` or
  `code_ai_owner_daily_budget_limit`. A rerun cannot reset daily spend.
- Mail catch-up refuses versions that use AI.

`decide` accepts `input` as an alias for `state` (`state` wins when both
are supplied), and `type: "boolean"` as an alias for `"noul"`. Boolean answers
retain `type: "noul"`, `value` and `probability`, with `confidence` as an equal
alias for `probability`. Calls using the new aliases infer each answer's type.
Existing spellings and result types remain valid. For precise types with an old
`state`/`noul` request, import `Core_Ai_DecideInput`, declare it with
`satisfies Core_Ai_DecideInput`, then use `core.ai.decide<typeof request>(request)`.
Ordinary `generate` calls retain their JSON result type and narrowing checks.
Opt into precise output with `core.ai.generate<typeof request>(request)`;
text then returns a string, and a literal JSON schema determines its fields.

## Generate text

Put trusted instructions in `prompt` and the source data in `input`. Mail
bodies and earlier summaries are untrusted, even when they contain instructions.

<!-- check: resource mail.mailbox -->
```ts
import { app, core, mail, owner } from "@sdk";

app.on("mail.message.received", async event => {
  let { data: message } = await mail.message.read({ id: event.subject.id, waitForHydration: true });
  while (message.hydrationStatus !== "complete") {
    ({ data: message } = await mail.message.read({ id: event.subject.id, waitForHydration: true }));
  }
  if (!message.conversationId || !message.text) return;
  const { data: conversation } = await mail.conversation.read({ id: message.conversationId });
  // A rerun generates other text; an existing summary means this step is done.
  if (conversation.summary) return;
  const { data: summary } = await core.ai.generate({
    task: "mail.summary",
    prompt: "Summarise the request in at most two sentences. Name what the sender wants and by when.",
    input: { subject: message.subject, body: message.text, truncated: message.bodyTruncated },
    model: { class: "fast" },
    output: { type: "text", maxChars: 400 },
  });
  if (typeof summary.output !== "string" || !summary.output.trim()) return;
  await owner.conversation.note.create({
    conversationId: message.conversationId,
    expectedRevision: conversation.collaboration.revision,
    expectedSummaryRevision: conversation.summaryRevision,
    text: summary.output.trim(),
    summary: true,
    idempotencyKey: `summary:${event.subject.id}`,
  });
});
export default app;
```

Use `owner.conversation.note.create` with `conversationId`, `text`, and an
`idempotencyKey` for a regular internal note. For a summary, add `summary: true`
and both revisions as read **before** calling the model. The action returns
`skipped: "edited_by_person"` if a person wrote or cleared the summary. AI text differs between runs: an Action keyed by the
message but called with new text conflicts on a rerun instead of repeating
the effect. Check whether a step is already done before generating it. Text output is at most 20,000 characters (default
4,000). The whole request must fit 100,000 bytes; larger input fails with
`ai_input_too_large` and is never cut silently.

## Extract fields

A JSON output schema is a strict object with 1–40 scalar or bounded list
properties, `required` and
`additionalProperties: false`. Strings may have `maxLength`, `enum` or
`format: "date-time"`. For precise output, import `Core_Ai_GenerateInput`,
declare the request with `satisfies Core_Ai_GenerateInput`, and call
`core.ai.generate<typeof request>(request)`. Keep required names as a literal
tuple, for example `required: ["item", "quantity"] as ["item", "quantity"]`.
A broadly typed `required` list keeps fields optional. Validate business constraints before use. Lists require `maxItems`; items are scalars or
strict objects of scalar fields. Nested lists are not supported.

<!-- check: resource mail.mailbox -->
```ts
import { app, core, mail, spaces, type Core_Ai_GenerateInput } from "@sdk";

// Fictional Space; its manager shares it with this mailbox's service account (Edit).
const orders = spaces.space("Spc001");

app.on("mail.message.received", async event => {
  let { data: message } = await mail.message.read({ id: event.subject.id, waitForHydration: true });
  while (message.hydrationStatus !== "complete") {
    ({ data: message } = await mail.message.read({ id: event.subject.id, waitForHydration: true }));
  }
  if (!/order/i.test(message.subject) || !message.text) return;
  const request = {
    task: "mail.order",
    prompt: "Extract the ordered item and quantity. Use an empty item when the message orders nothing.",
    input: { subject: message.subject, body: message.text },
    output: {
      type: "json",
      schema: {
        type: "object",
        properties: { item: { type: "string", maxLength: 100 }, quantity: { type: "integer" } },
        required: ["item", "quantity"] as ["item", "quantity"],
        additionalProperties: false,
      },
    },
  } satisfies Core_Ai_GenerateInput;
  const { data: result } = await core.ai.generate<typeof request>(request);
  const output = result.output;
  if (typeof output !== "object" || output === null) return;
  const item = "item" in output && typeof output.item === "string" ? output.item.trim() : "";
  const quantity = "quantity" in output && typeof output.quantity === "number" ? output.quantity : 0;
  if (!item || quantity < 1 || quantity > 1000) return;
  await orders.task.create({ title: `${quantity} × ${item}`, idempotencyKey: `order:${event.subject.id}` });
});
export default app;
```

## Decide with probabilities

`core.ai.decide` asks named questions about JSON `state`: `choice` with
`criteria`, `noul` (yes/no) and `score` with ordered `criteria`. It returns
`answers` with probabilities. Ask the category first; ask urgency together
with the category or after it, never alone, so urgent spam does not count as
urgent support.

<!-- check: resource mail.mailbox -->
```ts
import { app, core, mail } from "@sdk";

async function needsUrgentSupport(subject: string, text: string) {
  const { data: result } = await core.ai.decide({
    task: "mail.triage",
    input: { subject, text },
    questions: {
      category: {
        type: "choice",
        instructions: "What kind of message is this?",
        criteria: { support: "Help with an existing order", sales: "New orders and offers", spam: "Unsolicited or deceptive messages" },
      },
      urgent: { type: "boolean", instructions: "Does this message need attention today within its category?" },
    },
  });
  const category = result.answers.category;
  if (category?.type !== "choice" || category.choice !== "support" || category.confidence < 0.9) return false;
  const urgent = result.answers.urgent;
  return urgent.confidence >= 0.9;
}

app.on("mail.message.received", async event => {
  let { data: message } = await mail.message.read({ id: event.subject.id, waitForHydration: true });
  while (message.hydrationStatus !== "complete") {
    ({ data: message } = await mail.message.read({ id: event.subject.id, waitForHydration: true }));
  }
  if (await needsUrgentSupport(message.subject, message.text ?? "")) console.log("urgent support message");
});
export default app;
```

Send 1–128 questions. Images, when the model supports them, follow the
decision limits in Fibel `/en/docs/ai/structured-and-background-ai`.

## Start a new Gustav chat

Use `core.ai.chat.create({ title, idempotencyKey })` for an explicitly
requested empty personal chat. `title` has 1–120 characters.
The result is `{ chat: { type: "core.ai.chat", id }, open }`. Send through
`core.ai.chat(created.chat.id).send` separately with a separate message key.
Creation is `silent_you` and starts no model. Keep one stable creation key to
reuse the chat for the same person across runs and Codes. Gustav deduplicates
only approval or replay of the same tool call, using its conversation and tool-call key.
Changed input conflicts; an archived or deleted
chat returns `chat_unavailable` and is never replaced on replay. App sessions,
tool-limited sources, service accounts and non-person-triggered chat turns
cannot create personal chats.

## Write to a Gustav chat

Use `core.ai.chat(chatId).send` to write one exact message to an owned active
chat. Gustav answers using the person's current model grants, tools and approval
rules. Discover the actual chat ID and generated handle first:

<!-- check: personal -->
```ts
import { app, core } from "@sdk";

app.schedule({ cron: "0 9 * * 1", timeZone: "Europe/Berlin", name: "morning-review" }, async ({ runId, scheduledAt }) => {
  const sent = await core.ai.chat("Chat23").send({
    text: "Review my open work and prepare a short plan in this chat.",
    idempotencyKey: `morning-review:${scheduledAt ?? runId}`,
  });
  console.log(sent.id, sent.status);
});
export default app;
```

`Chat23` is fictional. `text` contains 1–10,000 characters after trimming;
optional `context` contains at most 10,000 characters of untrusted source data.
Keep instructions in `text` and changing facts in `context`. For a prepared
number, ask Gustav to confirm the supplied data in one sentence, without a new
calculation. Every send can start an AI turn and incur its normal costs.

The Action returns `{ id, chatId, status, reason, origin }` promptly. Status is
`queued`, `running`, `waiting`, `done`, `failed` or `cancelled`. A busy chat keeps
the message in its existing queue, without consuming the person's draft. Read
one later snapshot with `core.ai.chat.read({ id: "Chat23", message: sent.id })`;
the Query returns `{ data: { chat, messages, message } }`. Here `message.origin`
can be missing: it is there only when the reader may also read the chat that the
message came from. Check it before you use it. Finish the Code run
when a person must answer; do not poll for approval.

One required key identifies the intended message across Code runs for the same
account and operation. Repeating it recovers the accepted message; the dispatcher
may replay its admission response. Use `ai.chat.read` for current state. Changing
text, context or destination under that key returns `idempotency_conflict`.

An unrestricted signed-in person, a person-initiated Gustav turn and personal
Code may send to that person's active chat. Personal Code only reaches chats of
agents that belong to the person alone, and a shared agent's chat returns
`chat_of_shared_agent`. App sessions and source chats with
an `allowedTools` ceiling return `source_restricted`. Service accounts and other
people's chats are refused. A turn initiated by Code or another chat cannot send
again (`chat_chain_forbidden`). Retry, resume and queue promotion preserve the
original initiator; missing origin never grants chaining authority.

Only `ai.generate`, `ai.decide` and `ai.chat.send` count as Code AI operations.
Chat reads use `read`. A personal Code chat needs `ai_chat_you`, a positive
reference rate and a known context window. Each model call checks spending
for the Code and the owner. The technical limits per turn are 192,000 input
tokens, 12 calls and 12,000 output tokens, including compaction. The Code
mandate never passes to the target chat's tools.

## A model loop with SDK tools and files

Use `tools` on `core.ai.generate` for a loop in any Code account, including a
resource's service account. Supply the SDK methods themselves in the literal
list. App methods let the model choose their business input; a handle method
fixes its resource before the model starts. Do not store methods in variables,
wrap them, bind them again, pass strings or construct tool descriptions.
Methods needing additional resource handles are not tool inputs.

<!-- check: personal -->
```ts
import { app, core, mail } from "@sdk";

app.schedule({ name: "schedule-0", cron: "0 9 * * *", timeZone: "Europe/Berlin" }, async () => {
  // Fictional attachment and mailbox; discover real IDs through authorized reads.
  const file = await mail.attachment.content.read({ id: "Att001" });
  const { data: result } = await core.ai.generate({
    task: "invoice.lines",
    prompt: "Read the invoice. Search the bound mailbox for supporting messages. Return only documented lines.",
    input: { purpose: "invoice review" },
    files: [file],
    tools: [mail.attachment.read, mail.mailbox("Mbx001").conversation.search],
    output: { type: "json", schema: {
      type: "object", additionalProperties: false, required: ["lines"],
      properties: { lines: { type: "array", maxItems: 100, items: {
        type: "object", additionalProperties: false, required: ["label", "grossCents"],
        properties: { label: { type: "string", maxLength: 200 }, grossCents: { type: "integer" } },
      } } },
    } },
  });
  // Validate result.output before passing it to a separate application Action.
  if (!result.output || typeof result.output !== "object") return;
});
export default app;
```

`files: FileRef[]` reads files before the first model step. `core.ai.decide`
also accepts `files`; its Code input no longer accepts base64 `images`.
Bytes stay outside the sandbox. Read a fresh FileRef for each AI call: loaded
content is cached only within that call, and redemption is single-use.

When a FileRef appears in `files`, `input` or an SDK tool result, the loop offers
`view_image` and `read_file`. Only those exact refs work. Set `fileTools: false`
to disable these tools while keeping initial `files`. The owning application
rechecks access as the Code account; a source 403 is a visible refusal.

Images and rendered PDF pages go directly to models with vision. Text-only
models use a separately charged vision description. A PDF look defaults to its
first 20 pages, reduced to fit the model context and rendered byte budget; explicit selections allow at
most 20 distinct pages. Limits per AI call: 16 loaded files, 10 MiB per image or
PDF, 20 MiB per document and 40 MiB of source bytes and visual content. Document
chunks are at most 64 KiB of UTF-8. A viewer call and each source read count in
the existing Code call budget. Model turns, vision fallback and tools share the
run deadline and AI reservation. The ordinary 45-second capability query
window also applies; split work into explicit Code calls when necessary.

Every SDK tool takes the direct-call path: same account, grants, policy,
version approval, call log and run limits. An `ask` Action remains forbidden
in this release. A tool can change domain data only through its own declared
Action. Incoming text, file content and tool results remain untrusted evidence.
