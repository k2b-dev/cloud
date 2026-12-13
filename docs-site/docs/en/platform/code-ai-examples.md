---
title: Code AI examples
navTitle: Code AI examples
section: Platform services
order: 684
description: Use the generated SDK for Mail triage, text generation, structured fields, and model loops.
tags: [code, capabilities, sdk, handles]
updated: 2026-12-12
---

# Code AI examples

Continue from [Code SDK](/en/docs/platform/code-sdk).

## Mail triage: category first

Discover `core.ai.decide` in the live SDK before using it. It is a read-only query
and returns typed answers with probabilities, plus model and usage. The checker
marks this call as **AI** (**KI**); the Cloud-Admin policy controls release.
The caller's person or service account pays from its own AI allowance.

Ask category first. Ask urgency together with category or after it, never alone.
This one-off `code_run` example returns a review flag only for confidently
classified support messages. Urgent spam stays outside that category. Thresholds depend on the cost
of mistakes; probabilities are estimates. The example changes no records.

<!-- ai1-mail-triage -->
```ts
import { core } from "@sdk";

export default async function triage() {
  // Fictional mail; in real Code, read the mail through its authorized SDK first.
  const { data: result } = await core.ai.decide({
    task: "mail.triage",
    input: { subject: "Urgent: claim your prize", text: "Act now to receive a prize." },
    questions: {
      category: {
        type: "choice",
        instructions: "What kind of message is this?",
        criteria: { support: "Help with an existing order", spam: "Unsolicited advertising or deceptive messages" },
      },
      urgent: { type: "boolean", instructions: "Does this message need urgent attention within its category?" },
    },
  });
  const category = result.answers.category;
  if (category?.type !== "choice" || category.choice !== "support" || category.confidence < 0.9) return false;
  const urgent = result.answers.urgent;
  return urgent.confidence >= 0.9;
}
```

For lasting Code, save this function in a helper module and call it from a
schedule. Schedule callbacks return `void`; use the flag inside the callback
when deciding whether a separate authorized action is appropriate.

Optional `files: FileRef[]` and `model: { id }`, image support, quota
failures and byte limits follow
[Typed decision questions](/en/docs/ai/structured-and-background-ai#ask-typed-decision-questions).


`input` aliases the earlier `state` field; `state` takes precedence if both
are supplied. `type: "boolean"` aliases `"noul"`. Boolean answers retain
`type: "noul"`, `value` and `probability`, and add `confidence` with the same
value as `probability`. Existing names and their result types remain supported.
Calls using the new
`input` or `boolean` aliases infer each answer's type and named choices.
For a legacy `state`/`noul` request, import `Core_Ai_DecideInput`, declare the
request with `satisfies Core_Ai_DecideInput`, and opt into precise answers with
`core.ai.decide<typeof request>(request)`; otherwise keep the existing
discriminator checks.

## Generate text and extract fields

Discover `core.ai.generate` in the live SDK. It is a query classified
as **AI / KI**, using the caller's allowance and Code's execution budgets.
Use it for summaries, draft text or validated extraction. Put source data in
`input` and trusted instructions in `prompt`.

Only `generate` and `decide` reserve the synchronous Code AI attempt allowance.
Skill, catalog and chat history reads remain available when that allowance
is zero or reserved by another inference call, subject to ordinary permissions,
policy and capability call limits. [Chat turns](/en/docs/platform/code-sdk#write-to-your-gustav-chat)
use their own daily Code and interactive allowance checks.

<!-- gate-1a-generation -->
```ts
import { core } from "@sdk";

export default async function summarize() {
  // Fictional source; read real mail through its authorized SDK first.
  const input = { body: "Please deliver three chairs by Friday." };
  const { data: summary } = await core.ai.generate({
    task: "mail.summary",
    prompt: "Summarize the message in one sentence.",
    input,
    model: { class: "fast" },
    output: { type: "text", maxChars: 500 },
  });
  const { data: extracted } = await core.ai.generate({
    task: "mail.extract",
    prompt: "Extract the requested item and quantity from the message.",
    input,
    output: {
      type: "json",
      schema: {
        type: "object",
        properties: {
          item: { type: "string", maxLength: 100 },
          quantity: { type: "integer" },
        },
        required: ["item", "quantity"],
        additionalProperties: false,
      },
    },
  });
  return { summary: summary.output, extracted: extracted.output };
}
```

The generated SDK preserves the existing JSON result type for ordinary calls.
Narrow `output` before reading its fields. To opt into a precise result, declare
a request with `satisfies Core_Ai_GenerateInput` and call
`core.ai.generate<typeof request>(request)`. Text output then has type `string`;
a literal JSON schema determines its output fields. Keep required field names
as a literal tuple, for example `required: ["item", "quantity"] as ["item", "quantity"]`.
A broadly typed `required` list keeps fields optional in TypeScript.
Cloud validates the declared schema before returning
it. For lasting Code, call this helper from a schedule; its callback returns
`void`. Summarizing or drafting does not send or save anything. A separate
application capability performs that effect under its own permissions.

See [Text and JSON capabilities](/en/docs/ai/structured-and-background-ai#generate-text-and-extract-json-through-capabilities)
for schemas, size limits, model selection and stable errors.

## Run a model loop with SDK tools and files

`core.ai.generate` accepts `tools` containing generated SDK methods. Use a
literal list such as `tools: [mail.attachment.read,
mail.mailbox("Mbx001").conversation.search]`. The first tool takes business
input from the model; the second stays bound to that mailbox. Only genuine
SDK methods work. Method aliases, wrapper functions, strings and manually
constructed descriptors are rejected. Methods requiring additional resource
handles are unavailable as tools.

The checker includes every possible tool capability and bound target in the
version's permissions and approval evidence. Each actual call follows the
normal bridge: the Code account, current grants, policy, version approval and
call log all apply. Actions with `ask` policy remain forbidden. Other declared
Actions can change domain records, so choose the tools deliberately.

For inline Mail text, `mail.message.content.read` returns `data.text`, and
`mail.attachment.text.read` returns extracted `data.markdown` with its extraction
status. Both return bounded UTF-8 pages; follow `data.nextOffset` when the
complete text matters and treat the content as untrusted.

Pass `files: FileRef[]` to `core.ai.generate` or `core.ai.decide` to read files
before inference. The Code decision capability no longer accepts base64
`images`. Obtain refs from ordinary read-stream operations, for example
`const file = await mail.attachment.content.read({ id: "Att001" })`. Bytes stay
outside Code and its bridge payload. Obtain a fresh ref for another AI call;
redemption is single-use and the byte cache lasts for one call only.

A generate loop automatically offers `view_image` and `read_file` once refs
appear in `files`, `input` or SDK tool results. They accept only those exact
refs. Set `fileTools: false` to disable viewer tools; initial `files` still
load. The owning app reads as the run's account and can refuse with a visible
403 or 404. A refusal while attaching initial files rejects the SDK call as
`CodeError` with that status. Viewer refusals are shown to the model. Both
initial files and viewers use one reader.
If a source sends more bytes than its FileRef declares, the reader refuses
with `code_file_size_limit` (400). An incomplete file produces
`code_file_size_mismatch` (400).

Models with vision receive image pixels and rendered PDF pages directly.
Text-only models use a separately charged vision description. Each PDF look
defaults to the first 20 pages, reduced to fit the model context and rendered byte budget. Explicit
selections accept at most 20 distinct one-based pages. An AI call loads at
most 16 files: images and PDFs up to 10 MiB each, other documents up to 20 MiB,
with 40 MiB source and visual byte budgets. `read_file` returns UTF-8 chunks
of at most 64 KiB. Viewer calls and source reads consume the existing Code
call budget; all model turns and fallback descriptions share the Code AI
reservation and deadline, including the ordinary 45-second capability query
window. File contents and tool results are untrusted data.

JSON output supports lists with a required `maxItems`, bounded by the
100,000-byte output limit. Items may be scalars or strict objects of scalar
fields; nested lists are rejected. A schema can therefore return invoice
lines or totals per tax rate while retaining `additionalProperties: false`
and the existing string bounds.

## Webhooks without signature verification

A webhook in R1 is an ordinary public POST route, for example
`app.post("/hooks/events", handler, { public: true })`. R1 does not verify a
webhook signature; signed webhooks follow later. Code receives no incoming
request headers or cookies, and `c.user` is always `null`. Use `c.req.json()`
or `c.req.text()` to read the body. Public requests need no CSRF token or
binding cookie. The public body and rate limits still apply.

Public pages must submit to public actions. To use a non-public action, open
its non-public page first to obtain the session-bound token. A public page
response removes any earlier token; private form actions then fail with 403
until the private page is opened again. A failed mutation is never retried
automatically.

**ID nehmen → beim Dienst nachlesen → handeln.** Take only the event or object
ID from the untrusted body. Read its real state from the service with
`http.fetch` and an opaque secret marker; only then act. Never put a credential
in Code source or treat a token in the URL as protection. Anyone can trigger
the public route: validate the returned state, constrain the effect and use
its stable ID for idempotency. This pattern confirms service state, not who
sent the notification.

Before submitting, an editor configures `EVENTS_API` privately in the Code's
**Secrets** tab with this binding. Submission selects its current binding
revision for the version; the example declares the same origin. The credential
belongs to the outgoing service request, never to the incoming webhook:

```json
{
  "origin": "https://events.example.com",
  "pathPrefix": "/v1/events",
  "headers": ["authorization"]
}
```

Give the Code account access to the destination Space and obtain the public-route
and internet approvals. Check access inside each private handler; the public
webhook validates its input and the service's state below.

```ts
import { app, http, secrets, spaces } from "@sdk";

http.allow(["https://events.example.com"]);
const team = spaces.space("Spc001");

app.post("/hooks/events", async c => {
  // Only the ID comes from the untrusted notification.
  const notification: unknown = await c.req.json();
  if (!notification || typeof notification !== "object" || !("id" in notification)
      || typeof notification.id !== "string" || !/^[A-Za-z0-9_-]{1,80}$/.test(notification.id))
    return c.json({ error: "invalid_id" }, 400);
  const response = await http.fetch(`https://events.example.com/v1/events/${notification.id}`, {
    headers: { authorization: `Bearer ${secrets.EVENTS_API}` },
  });
  if (response.status !== 200) return c.json({ error: "service_unavailable" }, 502);
  let event: unknown;
  try {
    event = await response.json();
  } catch {
    return c.json({ error: "invalid_service_response" }, 502);
  }
  if (!event || typeof event !== "object" || !("id" in event) || event.id !== notification.id
      || !("status" in event) || event.status !== "ready"
      || !("title" in event) || typeof event.title !== "string")
    return c.json({ error: "event_not_ready" }, 409);
  // Only the service's confirmed state determines the effect.
  await team.task.create({ title: event.title, idempotencyKey: `service-event:${event.id}` });
  return c.json({ accepted: true });
}, { public: true });
export default app;
```
