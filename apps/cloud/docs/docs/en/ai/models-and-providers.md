---
title: Models and providers
navTitle: Models and providers
section: AI
order: 1020
description: Configure models and providers without exposing credentials to application clients.
tags: [ai, models, providers]
updated: 2027-01-01
---

# Models and providers

Configure a provider connection, add its models, then assign model variants to
classes. Applications request a class; the operator can change its model
without changing application code. This release removes the old profile
configuration. Follow [Upgrading to model classes](/en/docs/operations/upgrading-to-model-classes)
before upgrading an existing installation.

Browser and CLI clients import model request schemas, picker types,
`aiModelClassFallbackChain`, `aiModelSupportsSlot` and `aiReplacementProblem`
from `@k2b/cloud/shared`. Use the latter two when offering assignment and
replacement choices; the server enforces the same requirements. The `@k2b/cloud/ai`
entry point executes server work and must not be bundled into a client.

## Create a provider connection

In **Administration → AI → Models**, choose **Add provider**. If the provider
was created but its key or headers could not be saved, retry to finish those
steps. The dialog keeps the created provider and its current revision. If someone else
changes its address or type meanwhile, or deletes it and creates it again under the same
ID, the dialog shows the address that is stored now and keeps the key and headers you
typed. It sends them only when you save again. Each provider ID and model ID exists once.
The API answers a second one with status 400 and the code `id_taken`.

Use `cld admin ai providers add --input-file provider.json --yes`. For example:

```json
{
  "id": "local",
  "type": "ollama",
  "label": "Local inference",
  "baseUrl": "http://inference:11434",
  "dataBoundary": "private"
}
```

The provider owns its connection type, base URL, data boundary, enabled state,
and optional logo. A missing URL uses the provider's default; OpenAI-compatible
connections require an explicit URL. IDs cannot change after creation.

## Choose the data boundary

The data boundary says where the requests to a provider go. When you add a
provider under **Administration → AI → Providers**, **Where do the requests
go?** asks for it, and each answer shows a picture of it. You state the
boundary; Cloud does not check it against the address.

| `dataBoundary` | Administration label | Who uses its models |
| --- | --- | --- |
| `private` | Private | Everyone the model is shared with, including apps that ask only for private models |
| `hosted` | Hosted | Everyone the model is shared with, except apps that ask only for private models |
| `restricted` | No promise | Only application server code that names a model ID |

Choose `restricted` for a provider that makes no data-protection commitment,
such as a free API tier that may train on its inputs. Cloud keeps its models
away from every use by a person:

- Assistant chat, the model picker, workflows, code and the
  OpenAI-compatible API never offer or run them;
- classes, the image tool, the audio tool and live dictation cannot be
  assigned to them, so a class request never resolves to one;
- they get no chat access: new models are not shared with signed-in people,
  and saving a grant fails with `restricted_boundary`;
- the provider accepts only chat models; audio models fail with
  `restricted_boundary`.

The boundary is fixed for `restricted`, and the dialog says so next to the
question as soon as you choose it: a provider never changes to or from
it, and such an update fails with `boundary_fixed`. Running chats and
background tasks keep a model they already resolved, so a later change could
not take effect safely. Create a new provider for another boundary. Private
and hosted providers can still switch between those two.

An application uses such a model by storing its ID in an application setting
and passing `model: { id }` from server code; see
[Use a model without a data-protection commitment](/en/docs/ai/structured-and-background-ai#use-a-model-without-a-data-protection-commitment).
Copy the ID from the model's **Access** section. **AI → Usage** shows which
application calls which model.

Supply a key separately with `cld admin ai providers key local --key-file key.txt --yes`.
Keys and additional headers are encrypted and write-only. Reads return
`credentialSet` and `requestHeaderNames`. A stored key does not mean the
connection has been tested successfully. In the dialog, **Test connection**
checks the address and the key before you save. A refused key or address is
marked at its field, and everything you entered stays. Extra headers are supported for vLLM
and OpenAI-compatible connections, at most 32 for each. The dialog marks a header with
an invalid name or value, and the first one too many, at its row and creates no provider
until you correct it. For a stored provider, a new row with the name of a stored header
replaces its value. Upper and lower case make no difference. Changing the connection type or base URL
clears the stored key and additional headers and resets the connection status.
Enter the key again and test the connection after either change.

Run `cld admin ai providers test local` to test the connection, or
`cld admin ai providers models local` to discover provider model identifiers.
Tests and discovery time out after ten seconds. A rejected key, unreachable
connection, and other failure have distinct status codes. Runtime calls also
update connection status; a later success clears a previous failure.

## Add models and variants

Use `cld admin ai models add local --input-file models.json --yes`. The file
contains one model or an array:

```json
{
  "id": "local-chat",
  "providerModel": "qwen3",
  "label": "Local chat",
  "description": "For everyday questions",
  "capabilities": ["tools", "vision"]
}
```

The model dialog proposes globally unique IDs using the provider and model
identifier. Open **Advanced** to correct an ID before creating models. When
the provider returns an empty model list, enter its model identifier manually.

Declare only capabilities supported by the provider model. Chat models can
support tools and vision. Audio models use `kind: "transcription"`, support
OpenAI or OpenAI-compatible providers, and have only their standard variant.
Decision models use `kind: "decision"`, an OpenAI-compatible provider and a
required `contextWindow`. They support token prices, have only a standard
variant, and never appear as chat models. Optional `vision` is the
administrator’s declaration of image support by both the provider and model;
Cloud does not probe it. cortecs currently ignores decision images. See
[Configure decision models](/en/docs/operations/decision-models) before upgrading.

Streaming is a provider runtime capability, not a model configuration field.

Every model gets a standard variant with the model's ID. Add named variants
with `cld admin ai variants add local-chat --input-file variant.json --yes`:

```json
{ "slug": "deep", "label": "Thorough", "hint": "For difficult questions", "reasoningEffort": "high" }
```

This variant's selectable ID is `local-chat:deep`. Variants inherit the model's
connection, capabilities, access and limits. They can override output limits,
prices and parameters. Variant `extraBody` entries replace matching model
entries. An empty hint uses the model description. `showInPicker: false` hides
an option from people's model lists without preventing an assigned class from
using it. The standard variant cannot be deleted separately.

All variants share model access and budget rules. Each variant can override
the reference rates in the installation's accounting unit. Chat and decision
models use prices per million tokens. Transcription and live dictation use
`{ "pricing": { "audioPerSecond": 0.0001 } }`. A missing rate leaves the
charge unknown. Setting all rates to zero makes it explicitly free.

Chat models with a positive input, output, or cache-write rate require a known
window and an output limit before they can be saved. Enter the provider's
documented `contextWindow` and either `maxOutputTokens` or the catalog's
reported `outputTokenLimit`. The same rule applies to a variant's effective
prices and limits. Administration flags existing incomplete models so an
administrator can fill in the missing limits. Free models and decision models
keep their existing rules.

An alarm that cannot run because model limits are missing names that cause in
the chat and asks for the model configuration to be completed. It does not
report an exhausted daily budget. Code chat calls return the translated
budget reason in the owner's locale, including the recovery step.

## Assign classes and tools

```bash
cld admin ai classes set balanced local-chat --yes
cld admin ai classes set thorough local-chat:deep --yes
cld admin ai classes set vision local-chat --yes
cld admin ai classes show --json
```

The picker shows Light (`fast`), Balanced (`balanced`), Thorough (`thorough`)
and Maximum (`maximum`). Saved selections and Code use the keys in parentheses.
An omitted request uses `balanced`. Empty classes try these alternatives.

| Requested class | Fallback order |
| --- | --- |
| `fast` | `balanced`, `thorough`, `maximum` |
| `balanced` | `fast`, `thorough`, `maximum` |
| `thorough` | `balanced`, `fast`, `maximum` |
| `maximum` | `thorough`, `balanced`, `fast` |

**Administration > AI > Model classes** lists every class and tool with its
model and provider, effort and price per million tokens. For each class it also
shows the calls and their cost of the last 14 days, counted by the class people
asked for, so an empty class shows the use its stand-in answered. Tools record
no class and show no figures. An empty class says which class stands in and
offers **Choose model** at its row.

Fallback applies only to empty assignments. Access denial, exhausted budgets,
disabled models and incompatible capabilities fail without choosing another
class. With all four classes empty, requests fail with `ai_no_model`. With AI
disabled, they fail with `ai_disabled`.

A chat model with vision reads images itself. The `vision` slot supplies a
fallback for text-only models when the chat permits image inspection. It
requires a chat model with vision capability. The `audio`
slot requires a transcription model. The `decision` slot requires a decision model. These slots do not use class fallback.
Use `none` in the CLI to empty a slot.

## Update request settings and prices

Inspect a model and its variants, then update only the fields you want to change:

```bash
cld admin ai models show local-chat --json
cld admin ai models update local-chat --input-file model-patch.json --yes --json
cld admin ai variants update local-chat:deep --input-file variant-patch.json --yes --json
```

A model patch can set shared prices or parameters:

```json
{ "pricing": { "inputPerMillion": 0.5, "outputPerMillion": 2, "cacheReadPerMillion": 0.05, "cacheWritePerMillion": 0.65 }, "contextWindow": 128000, "maxOutputTokens": 4096, "extraBody": { "custom": true } }
```

Compare provider requests for the same model with an unchanged set of tools, then
repeat after loading a tool. A longer shared prefix can help the provider
reuse input. Only its usage report demonstrates a cache hit. The final usage
snapshot per inference call supplies `cache_read` in `ai.inference_calls`.
An absent value means unknown. Zero means the provider reported no cache
reads. Compare these counts alongside cost, time to first output, and whether
the answer completed the task.

Set `cacheReadPerMillion` and `cacheWritePerMillion` in Administration,
the CLI, or the model API. An input token can be an ordinary input, a cache
read, or a cache write. It counts only once. If a read rate exceeds the input
rate, Cloud drops the read discount and uses the input rate. Cache writes
can cost more than ordinary input. A missing cache count or rate leaves the
corresponding tokens at the normal input rate. A malformed count leaves the
reference cost unknown. Existing calls keep their price snapshots.

Open a run to compare reference costs with the provider's reported amount and
currency. See [AI usage](/en/docs/ai/usage-and-feedback).

A variant patch can set the thinking level and override parameters or prices:

```json
{ "reasoningEffort": "low", "extraBody": null, "pricing": null }
```

Only supplied fields change. JSON `null` clears an optional value; clearing a
variant's prices restores its model's prices. Use the model ID alone to update
its standard variant. Commands also accept `--input <json>` or `--stdin` and
read the current model or variant revision before writing.

## Set the output budget

Reasoning and the visible answer share the output-token budget. A small limit
can leave no space for the answer after the model has reasoned. Set **Max output**
on the model or variant when you need a fixed budget; a variant overrides its
model, and an explicit per-request limit overrides both. Usage allowances can
still reduce a request's budget.

When no limit is configured, models use the provider-reported
output maximum, bounded by the estimated context space left after the prompt,
history, tools and response schema when the model's context window is known.
Without a known context window, Cloud sends the full reported output maximum.
Without a reported output maximum, models
retain the provider's default: a context window alone does not establish how
much output a provider accepts. Cloud does not take a fixed percentage of the
context window. This is an estimate, not a guarantee of the provider's tokenizer
or sufficient space for every answer.

The reported ceiling applies regardless of the thinking level or the adapter's
thinking capability: a model can spend output tokens on reasoning even when
the transport does not advertise it. An explicit output limit always takes
precedence over this automatic rule.

Discovery preserves `max_output_tokens` (or OpenRouter's
`top_provider.max_completion_tokens`) as `outputTokenLimit` when adding a model
through administration. An existing model can set this catalog field through
the model update API or CLI; `null` clears it. Services using `@k2b/cloud` 0.63
keep reading the catalog after the 0.71 upgrade without a library update.
For older OpenRouter and generic OpenAI-compatible catalog entries without either
output setting, Cloud tries the provider's model listing
when resolving the model. This lookup is bounded to ten seconds; unavailable
listings do not block generation. Saving the reported limit in the catalog
avoids that extra lookup. Set the model's `contextWindow` to its documented
value too: adapter default windows, including the 128,000-token fallback for a
generic compatible endpoint, are not model metadata and do not reduce its output
budget. Only the model's configured or discovered window bounds this estimate.
Provider defaults and reported limits can
change; verify them against the provider's model documentation.

If you set `maxOutputTokens` only to work around early truncation, follow
[Remove an output-limit workaround](/en/docs/operations/troubleshooting#remove-an-output-limit-workaround)
before clearing it. Keep intentional cost or response-size limits.

Nessi 5 has no separate typed reasoning-token budget. Cloud uses the shared
output budget. Operators can set provider-specific `extraBody` parameters.

An answer that reaches its output limit stays completed. Assistant and the
shared Gustav chat renderer show a persistent notice below it, including when
reasoning consumed at least 80% of its measured output tokens. **Continue
writing** sends a follow-up request to finish the answer, using the chat's
current model. The notice remains visible after reloading the chat.

## Set the thinking level

Set `reasoningEffort` on a variant. Chat uses that variant's setting. Every
provider type is reached through its OpenAI-compatible chat endpoint, so the
level is sent as `reasoning_effort`, or as `reasoning.effort` for OpenRouter.
Anthropic's OpenAI compatibility ignores it and returns no thinking text.
Structured tasks and compaction keep their task reasoning policy: low for
OpenAI, OpenRouter, vLLM and OpenAI-compatible providers, none for Gemini, and
provider defaults for the others. Provider-specific `extraBody` still applies.

Endpoint headers belong to provider connections. Configure them in administration
or use `PUT /api/admin/core/ai/providers/{id}/headers` with the current provider
`revision` and a `headers` patch of at most 32 names. A string sets a header, `null`
removes it, and omitted names keep their values. The API refuses a patch that names one
header twice, also in another spelling. Reads expose names only.

## Change or remove configuration

Updates require the current row's `revision`. A stale revision returns HTTP
409 with `code: "conflict"`, the full current object, `changedBy` and
`changedAt`. For a model or a variant, the answer also has `provider`, the one
that runs it now. Read both before deciding what to save again. Take the
revision from the last answer and never calculate it: a provider, model or
variant gets a new number with each save, and the numbers have gaps. No number is
used twice, so a change made for a provider that was deleted and created again
under the same ID also returns 409 and stores nothing. In the
administration editor, changes to different fields merge automatically.
Choose between the displayed values for fields both people changed; **Your
value** is the default. If such a conflict finds that the provider has
another address or type now, or was created again, the editor shows the provider
that is stored now and keeps your changes. It sends them only when you save
again. A refused deletion also shows what is stored now and waits until you press
the button again. Budget rules merge against the rule originally read,
while preserving other rules added in the meantime.

Inspect `/api/admin/core/ai/models/:id/usage` before deleting a model. Delete
requests supply replacements for every affected slot, including explicit
`null` choices, and decide whether to retarget projects, workflows and their
scheduled tasks. A replacement must preserve the model kind and required
capabilities and keep the same or a stricter data boundary. Private models
cannot be replaced by hosted models, and no reference can be replaced by a
`restricted` model.

Retargeting notifies owners. Without retargeting, fixed references fail when
next used. Running answers finish, and their history remains. A chat whose
explicit variant was removed falls back to the person's class, or balanced,
on its next turn and records a `model_replaced` timeline marker.

See [Structured and background AI](/en/docs/ai/structured-and-background-ai)
for the application contract and [OpenAI-compatible API](/en/docs/ai/openai-compatible-api)
for external clients.

Budget report links use `/admin/ai?sec=budgets&rule=people`; filtering and
pagination keep that selection. Old `ai-quotas` settings links redirect to
the people report by default, or the budget list for `view=rules`.
