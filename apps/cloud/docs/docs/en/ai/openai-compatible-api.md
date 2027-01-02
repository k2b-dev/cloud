---
title: OpenAI-compatible API
navTitle: OpenAI-compatible API
section: AI
order: 1025
description: Use your allowed Assistant models in external text clients with the API key of a service account.
tags: [ai, models, api, authentication, streaming]
updated: 2027-01-02
---

# OpenAI-compatible API

Use an external text client, such as a dictation app that cleans up transcripts,
with the Assistant models you may already use. Only the client's messages reach
the provider. This API has no Cloud tools, chats, files, memory, personalization,
projects or global instructions. For Assistant with tools, use the
[Cloud CLI](/en/docs/platform/cli-modules).

## Connect a client

An administrator must enable **OpenAI-compatible API** in AI settings
(`ai.openai_api_enabled`, off by default). You also need
[access to a chat model](/en/docs/ai/models-and-providers#add-models-and-variants).

You also need the API key of one of [your service accounts](/en/docs/identity/service-accounts).
What the account may do decides whether its key opens this API, and which models it finds there:

| Service account | Opens the API | With the models and the limit of |
| --- | --- | --- |
| Yours, with **Everything I may do** | At once | You |
| Yours, with **Only where I add it** | After you [let it use your AI models](#let-an-account-use-your-ai-models) | You |
| Of the organization | At once, but it finds only the models that are [shared with it](#connect-a-machine-account), and none without a share | The account itself |

Make an account of its own with **Only where I add it** for each program. Its key then opens
your models and nothing else. An account that you use elsewhere too keeps everything it has
there. A key with **Everything I may do** also opens all your data in Cloud.

**Assistant settings > AI gateway** shows the address and the ID of each of your models, with a
button to copy it. The tab appears only while the API is on. Configure the client with:

| Field | Value |
| --- | --- |
| Base URL | `https://<your-cloud>/api/ai/openai/v1` |
| API key | The API key of the service account |
| Model | A variant ID or `cloud/balanced` from `GET /models` |

Send the key as `Authorization: Bearer <key>`. Sessions and OAuth tokens are refused here,
and so are Code and the keys of an object, such as a Space, or of an application.

Listing models returns only allowed
chat variants and assigned classes (`cloud/fast`, `cloud/balanced`,
`cloud/thorough`, `cloud/maximum`), with `id`, `object: "model"`, `created: 0` and
`owned_by: "cloud"`. Transcription models, prices, provider details and data
boundaries are omitted.

Replace `<your-cloud>` and `VARIANT_ID`. With the key already loaded
into `CLOUD_MODELS_KEY` from your secret store:

```bash
curl 'https://<your-cloud>/api/ai/openai/v1/chat/completions' \
  -H @- \
  -H "Content-Type: application/json" \
  -d '{"model":"VARIANT_ID","messages":[{"role":"user","content":"Clean up this transcript: um, the meeting starts at ten."}]}' <<EOF
Authorization: Bearer $CLOUD_MODELS_KEY
EOF
```

## Let an account use your AI models

An account with **Only where I add it** starts without access to your models. Add it under
**Assistant settings > AI gateway**:

1. Select the field under **Access** and choose one of your service accounts. **New service
   account** creates one and shows its key once.
2. Choose **Save**. Only then the key opens the address.

The list says when each account was last used, here or anywhere else in Cloud. To take the models
away again, remove the account there and save. Accounts with **Everything I may do** do not stand
in the list, because their keys open the address anyway.

A program can change the same list:

```bash
curl 'https://<your-cloud>/api/ai/gateway/access' \
  -H @- \
  -H "Content-Type: application/json" \
  -d '{"principal":{"type":"service_account","serviceAccountId":"ACCOUNT_ID"},"permission":"read"}' <<EOF
Authorization: Bearer $CLOUD_FULL_KEY
EOF
```

`CLOUD_FULL_KEY` is the key of one of your accounts with **Everything I may do**.
`cld account service-accounts list` shows the ID of the account that you add.

| Route | Answer |
| --- | --- |
| `GET /api/ai/gateway/access` | `200` with `access`, the list of the accounts that you added. If you signed in yourself, each entry has `lastUsedAt` |
| `POST /api/ai/gateway/access` | `201` with the new entry in `access`, or `200` with the entry that was there already. An entry at rest then counts again |
| `DELETE /api/ai/gateway/access/{accessId}` | `200`, or `404` if you have no such entry |

Only you can see and change this list: signed in yourself, which includes your paired Cloud
app on the phone, with a key that may do everything you may do, or through a program that you
signed in to with the scope `admin`. Everybody else who is signed in gets `403`. `read` is the
only level.

You can add only your own service accounts with **Only where I add it**. For every account
that does not exist, is disabled, or belongs to somebody else, the answer is `403` with
`ACCOUNT_NOT_AVAILABLE`. For your account with **Everything I may do**, it is `403` with
`ACCOUNT_USES_RIGHTS_OF_ITS_PERSON`, because it can use your models already. A `409` means that
access was changed at the same moment: send the request again.

`lastUsedAt` is the last use of the account's current key that Cloud recorded, here or anywhere
else, as on the page **Service accounts**. It can lag a little. `null` means that this key was
never used, or that the account has no key at the moment. A request with the key of a service
account gets the list without `lastUsedAt`.

An entry with `atRest: true` is [at rest](/en/docs/identity/service-accounts#show-what-is-at-rest):
it stays in the list, but the key of its account gets `401` until the entry counts again. Add
the account again to make it count.

The entry opens your models and nothing more. What is shared with the account elsewhere counts
on its own.

## Connect a machine account

A program without a person uses a
[service account of the organization](/en/docs/identity/service-accounts). An administrator
opens the provider and the model in **Admin > AI** and adds the account under
**Access in Assistant**. A usual key of the account then opens the API with exactly these
models. A model for all signed-in people is not enough, because they are people. Without a
model, the key still opens the API: `GET /models` answers `200` with an empty list, and a
completion returns `404 model_not_found`.

## Request fields

`POST /chat/completions` accepts JSON. It generates one text answer.

| Supported field | Behavior |
| --- | --- |
| `model` | Required allowed variant ID or `cloud/<class>` |
| `messages` | Required non-empty array; text only |
| `temperature` | 0–2; omitted uses the profile/provider default |
| `top_p` | 0–1; forwarded in the provider's parameter format |
| `max_tokens`, `max_completion_tokens` | Positive integers; `max_completion_tokens` wins |
| `stream` | Boolean, default `false` |
| `stream_options.include_usage` | Include reported usage at the end of a stream |

Message content is a string or an array of `{"type":"text","text":"..."}`
parts, joined without a separator. `system` and `developer` messages become
the request system prompt, in order, separated by a blank line. `user` and
`assistant` messages retain their roles. Cloud adds no instructions.
The model profile's thinking level still applies; thinking output is omitted.

Unknown fields are ignored. These include `stop`, `seed`, `presence_penalty`,
`frequency_penalty`, `logprobs`, `user`, `thinking`, `enable_thinking`,
`chat_template_kwargs`, `top_k`, `reasoning_effort`, `metadata`, `store`,
`tool_choice` and `parallel_tool_calls`. They are not forwarded to the provider.

The following requests return 400:

| Rejected input | Error code |
| --- | --- |
| Non-empty `tools` or `functions` | `unsupported_parameter` |
| `n` other than 1 | `unsupported_parameter` |
| `response_format.type` other than `text` | `unsupported_parameter` |
| Any `audio` field, or `audio` in `modalities` | `unsupported_parameter` |
| `tool` or `function` message roles; assistant `tool_calls` or `function_call` | `unsupported_content` |
| Image, audio, file or other non-text content parts | `unsupported_content` |

Empty tool/function arrays, `n: 1`, `response_format: {"type":"text"}` and
`null` for any optional field are accepted.

## Responses and streaming

A normal response has `object: "chat.completion"`, the selected profile ID
as `model`, and one assistant message in `choices`. `finish_reason` is
`length` when the output limit was reached, otherwise `stop`.
`usage` contains `prompt_tokens`, `completion_tokens` and `total_tokens`
only when the provider reported them.

With `stream: true`, the response is Server-Sent Events. Each event is
`data: <json>\n\n`, without an `event:` line. Chunks use
`object: "chat.completion.chunk"`. The sequence is:

1. An assistant role delta with empty content.
2. Text deltas; thinking and tool blocks are omitted.
3. An empty delta with the final `finish_reason`.
4. If requested and reported, a usage chunk with `choices: []`.
5. `data: [DONE]\n\n`.

While the stream is open, Cloud sends the SSE comment line `: keepalive` every
5 seconds so that idle connections stay open. OpenAI clients ignore comment
lines.

Quota rejection and provider failure before the first text arrive as HTTP JSON
errors. A provider failure after text arrives as one `data: {"error": {...}}`
event; the stream then closes without `[DONE]`. Cloud keeps the request open
while the provider makes progress. With and without streaming, a provider that
sends nothing for 60 seconds before or during its answer fails the request with
`upstream_error`. The gateway waits at most 4 minutes for response headers, so
a non-streaming answer must be complete within that time. Use `stream: true`
for longer answers. Client disconnection cancels the provider call. Missing
usage after cancellation is booked as an estimate through the
normal inference accounting.

## Limits and usage

Requests of a person's service account use the current models of the person and count toward
the one chat allowance of the person, together with Assistant and all their other accounts.
If the person loses a model, reaches the limit, is locked or expires, the next request fails.
A service account of the organization has its own models and its own allowance, across all
its keys. The inference ledger attributes each call to task `openai-api` and records which
service account and which key asked. Administrators see the account in
[Usage and feedback](/en/docs/ai/usage-and-feedback#http-and-server-interfaces).
No request or response content is stored in the inference ledger.

An allowance is checked before each request. Requests that already run when it is
used up finish and count, so several at the same moment can go over it.

- **Output:** the requested output limit is capped by the model profile's
  `maxOutputTokens` and the remaining priced chat budget.
- **Context:** estimated input must fit the provider's context window.
- **Body size:** 16 bytes times the largest context window among your allowed
  chat models. The estimate assumes about four characters per token and up to
  four UTF-8 bytes per character. A profile with no explicit window counts as
  1,000,000 tokens, the largest supported adapter default.
- **Rate:** the existing `security.rate_limit_per_second` limit applies per IP.
- **Concurrency:** `ai.openai_api_max_concurrent_requests` defaults to four
  simultaneous requests for each person, across all their service accounts and all instances,
  and for each account of the organization. Typical clients use
  one or two connections. Four leaves room for a second client while limiting
  scripts that would crowd out other accounts. A Cloud process runs up to eight
  queued chat turns; these synchronous requests bypass that queue. Operators
  with more provider capacity can raise the limit to 64.

A request takes its slot after authentication, before Cloud reads the request
body, and holds it until the response ends; a request that is then rejected
releases it at once. Slots refresh every 30 seconds and expire after two
minutes if a process crashes. A concurrency refusal returns `Retry-After: 1`.
The limit relies on Valkey: if Valkey is unreachable for more than two minutes,
running requests lose their slots but continue, so the limit is best-effort
until they end.

**Models without reference prices have no usage limit.** As in Assistant, chat
allowances do not cover them. Only rate and concurrency limits protect their
use through this API. See [Usage and feedback](/en/docs/ai/usage-and-feedback).

## Errors

All errors use `{"error":{"message":"...","type":"...","param":null,"code":"..."}}`.
Messages follow the request locale (English or German); codes and types remain
stable. `param` names the offending field when applicable.

| Status | Type | Code |
| --- | --- | --- |
| 400 | `invalid_request_error` | `invalid_request`, `unsupported_parameter`, `unsupported_content`, `context_length_exceeded` |
| 401 | `authentication_error` | `invalid_api_key` |
| 403 | `permission_error` | `openai_api_disabled`, `ai_disabled` |
| 404 | `invalid_request_error` | `model_not_found`, `not_found` |
| 413 | `invalid_request_error` | `request_too_large` |
| 429 | `insufficient_quota` | `insufficient_quota` |
| 429 | `rate_limit_error` | `rate_limit_exceeded`, `too_many_concurrent_requests` |
| 502 | `api_error` | `upstream_error` |
| 500 | `api_error` | `internal_error` |

A request for a model you cannot use returns `404 model_not_found`. This
covers unknown models, models without your grant, models whose provider has no
credential, and AI turned off. `ai_disabled` appears only when an administrator
turns AI off during the request.

## Key isolation and revocation

To stop a program, end its key, delete its account, or take only the models away from an account
with **Only where I add it** under **Assistant settings > AI gateway**. In a terminal,
`cld account service-accounts remove-key <account-id> --yes` ends the key. For an account of the
organization, an administrator ends the key, disables the account, or removes it from the model.

Each of these changes affects the next request, and a request that Cloud has accepted but not
sent to the provider yet: Cloud checks the key, the account and the model again before it sends.
Such a request fails and incurs no charge. When its person or account was deleted, it gets
`401 invalid_api_key`, like the next one.

Older keys that were only for AI models (scope `ai:inference`) do not work any more, here or
anywhere else. The [changeover to one account for each API key](/en/docs/operations/deployment-upgrades#change-over-to-one-account-for-each-api-key)
ended them. Nobody can create such a key.

Turning off `ai.openai_api_enabled` stops new requests with existing keys too.
It does not cancel provider calls already running.
