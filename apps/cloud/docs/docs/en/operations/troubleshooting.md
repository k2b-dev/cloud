---
title: Troubleshooting
navTitle: Troubleshooting
section: Operations
order: 1180
description: Diagnose common application registration, request, data, and runtime failures.
tags: [troubleshooting, health, diagnostics]
updated: 2026-11-29
---

# Troubleshooting

Diagnose from the outside in.

Start at the gateway, then check registration, the application process,
dependencies, and finally the failing route or worker.

## Run the first checks

```bash
cld admin status
cld admin apps list
cld admin diagnose
```

In the monorepo, also run:

```bash
bun run dev:status
bun run dev:logs <app>
```

`dev:status` distinguishes a ready application from a container that is still
starting or has become unhealthy. `dev:start` and `dev:rebuild` wait for the
same direct readiness check and print the latest relevant startup error when it
fails.

Keep timestamps, application IDs, request IDs, and trace IDs from the failing
request.

## Application is missing

Check:

1. the process is running;
2. `APP_SECRET`, Postgres, Valkey and NATS JetStream are configured and available;
3. startup completed without a migration or lifecycle error;
4. the application logged a successful registration;
5. all containers use the same Compose network;
6. the registry contains the application ID.

A process that logs `NATS or JetStream is not ready; retrying` is still
starting and waits for NATS; see
[Restart NATS and applications together](/en/docs/operations/nats-operations#restart-nats-and-applications-together).

A clean shutdown removes the registry entry. A crashed instance can remain
visible for up to the registry expiry window.

## Route returns the wrong service or 404

Inspect gateway route warnings.

Route prefixes must start with `/`. Two applications cannot own the same exact
prefix. The gateway uses the longest matching prefix.

Confirm that:

- `defineApp({ routes })` declares the public prefix;
- the application router mounts the same path;
- the typed client uses the same API base URL;
- the gateway rebuilt its route table after registration.

See [Routing](/en/docs/build/routing).

## Application cannot read settings

In **Administration → Settings**, an **Unreadable** badge and a notice mean a saved row exists
but this application cannot decrypt or validate it. The displayed value is the
environment fallback or default currently in use. Files administration shows a
notice when its saved configuration cannot be read. Ordinary saves fail with
HTTP 409 `setting_unreadable`; they preserve the saved row.

Check that every container uses the same stable `APP_SECRET`, then check the
setting definition and validation rules. Restoring the correct key lets the
application read the original value again. If the saved value is no longer
needed, explicitly replace it with a complete new value or reset it to the
default. Reset deletes the saved row.

Assistant storage and database settings, Linux identities, outgoing-mail
retention, Mail's contact directory, and Gateway Ops log retention also show a
warning for each unreadable setting. Select **Replace stored value** only for
the settings you intend to replace. Saving another field leaves unselected
unreadable values in storage. A failed save keeps the draft and replacement
choices open so you can correct the problem and save again.

For Files, enter a nonempty Filegate token with the complete configuration to
replace the unreadable configuration. Without a token, the API returns HTTP
409 `configuration_unreadable`. Alternatively, choose **Reset configuration**
in the Files notice or run `cld filesv2 admin configuration reset --yes`; both
storage areas return to disabled defaults. This removes configuration, not
files in Filegate.

Core still starts when it cannot read its stored Web Push keys, but browser
notifications stay off and Core logs
`cannot read setting "notifications.web_push_…"`. Core does not create new
keys over the stored ones. Restore the correct `APP_SECRET` to keep the
existing browser subscriptions. To start over with new keys, an administrator
deletes both settings with
`DELETE /api/admin/core/settings/notifications.web_push_public_key` and
`DELETE /api/admin/core/settings/notifications.web_push_private_key`. Core
creates a new key pair the next time it needs one, and every person turns
browser notifications on again.

See [Runtime configuration](/en/docs/operations/runtime-configuration) and
[Settings](/en/docs/platform/settings#access-settings-outside-a-request).

## Postgres or Valkey is unavailable

Resolve the service name from inside the application container.

Confirm `DATABASE_URL` and `REDIS_URL`, network membership, credentials, and
service health.

Valkey defaults to localhost when `REDIS_URL` is absent. That is normally wrong
inside a container.

## Setup waits for a table lock

An application start logs `Migration waits for a lock and tries again` with
the table and the sessions that hold a lock on it, such as `pg_dump`. Setup
needs to add a column, an index, or a trigger, and another session holds a
conflicting lock: a backup, an index build, or a long transaction. Queries of
that table keep running, because setup waits at most two seconds per attempt.

After about 40 seconds, setup fails with
`Migration could not lock TABLE in 8 attempts` and the same sessions. When it
names no session, another migration's advisory lock was in the way, or the
session ended meanwhile. The next start tries again. Let the backup or the
build finish, or end the long transaction, and start the application again.

Starts that change nothing take no lock that waits behind a backup or an index
build, and do not wait. This holds for
Core's log, audit, workflow and event tables, for AI conversations, and for
Spaces. A Spaces start used to lock every Spaces table on each start, so it
waited behind a backup; it no longer does. The first Spaces start after the
update changes nothing in its schema.

## A background index build logs a deadlock

Queries keep working while background indexes build, but can take longer
until the index is valid. A PostgreSQL deadlock (`40P01`) or unavailable lock
(`55P03`) gets at most two retries per index, after 2 and 4 seconds. The
warning names the index and includes `retryInMs`; a successful build logs
`Built the … index`.

If the log says `transient retry budget exhausted`, or reports another SQL
error, inspect the reported cause and resolve the conflicting migration or
database error. The next attempt can build the index: a later retention sweep,
a chained request, or the next service start for a startup-only build. Other
SQL errors do not receive these transient retries. The two delays are a
heuristic for short collisions; they do not cover the competing migration’s
entire retry window of about 40 seconds.

During maintenance, a retry waits for background work to resume and then
rechecks its table lease before touching the index. If a tracked retention
sweep is waiting there, its maintenance drain can reach the 30-second deadline;
the pending work still counts as in flight until resume. Check the maintenance
drain diagnostics before treating the service as quiet.

## Postgres requires pg_textsearch

Core or Notebooks setup, an application that publishes Skills, Mail,
or a `psql` query fails with
`pg_textsearch must be loaded via shared_preload_libraries` or
`could not access file "$libdir/pg_textsearch"`. The database has optional BM25
indexes, and this Postgres server does not load their library. Native search
cannot take over, because Postgres rejects every statement on those tables.

Load the library again, or remove BM25 while it is loaded; see
[Keep the library loaded while BM25 indexes exist](/en/docs/operations/deployment-requirements#keep-the-library-loaded-while-bm25-indexes-exist).

## Authentication works but access is denied

Inspect the resolved actor and access subject. Then inspect the resource grant
and requested permission.

Do not debug authorization from display-only user group fields.

See [Authorization](/en/docs/identity/authorization).

## Background work does not progress

Check whether the worker started, whether work is queued, whether a lease is
active, and whether the latest trace is failed or stuck.

Confirm that the process calls the matching lifecycle start method.

See [Lifecycle background work](/en/docs/automation/lifecycle-background-work).

## Remove an output-limit workaround

Cloud 0.71.0 can reduce a reasoning model's reported output limit using an
adapter fallback window, or omit the limit when the transport does not
advertise thinking. After upgrading the services that run inference to a
release containing the fix for [#3103](https://github.com/k2b-dev/cloud/issues/3103),
you can remove a `maxOutputTokens` override used only for this problem:

1. Inspect the model in **Administration → AI → Models**, or with
   `cld admin ai models show <model-id> --json`. Confirm that `outputTokenLimit`
   contains the provider's reported maximum. Set `contextWindow` only to a
   documented model value; leaving it empty preserves the full reported maximum.
2. Clear the workaround on the model and any variant that overrides it. A
   model or variant update with `{ "maxOutputTokens": null }` clears that field;
   a variant then inherits its model's value.
3. Repeat a representative long request in Assistant or
   `cld assistant -p --model <model-id>`. Check that the answer completes and
   inspect **AI → Usage** if it still reaches its output limit. Usage allowances,
   explicit request limits and provider-side limits can still reduce output.
   If the provider rejects the request for exceeding its context window, set
   the model's documented `contextWindow` and retry.

Keep intentional cost or response-size limits. Without a reported maximum,
Cloud keeps the provider's default. Application services bundled with an older
`@k2b/cloud` need a library update and redeployment to use this fix for their
own inference calls. See [Set the output budget](/en/docs/ai/models-and-providers#set-the-output-budget).

## AI turns end with a provider error

A chat turn, including one that runs scheduled or in the background, repeats a
model call that failed transiently before any output, at most twice. Each
retry logs the warning `AI provider call retried` under `ai:executor`.
Frequent retry warnings point to a rate-limited or unstable model provider. A
turn still fails when:

- the error persisted through both retries;
- the error was permanent, such as an invalid key;
- the call failed after it streamed output;
- the provider asked for a wait over 60 seconds;
- the wait would have ended after the turn's run time limit.

See [Transient provider failures](/en/docs/ai/chat-runtime-and-streaming#transient-provider-failures).

The chat, `cld`, and the turn's stored error show only a worded reason, such
as "The model service did not answer." To find the cause, filter `ai:executor`
for the error `AI turn failed`: it carries the conversation and turn IDs, the
reason `code`, and the provider's own message as `error`. The provider call's
message also stays on its usage record. See
[Failed turns](/en/docs/ai/chat-runtime-and-streaming#failed-turns).

If `cld assistant` stops following a turn that keeps running in Assistant, the
profile still uses an `assistant` CLI plugin from an earlier release. Run
`cld plugins update assistant` for that profile; see
[Conversation streams announce provider retries](/en/docs/reference/deprecations-and-migrations#conversation-streams-announce-provider-retries).

## Assistant routines no longer run

This release retires scheduled chat routines. Restarting or restoring a chat does not resume them. See [Routines became Code](/en/docs/operations/routines-to-code).

## AI turns stop using tools before they finish

A turn answers without further tools in the last tenth of its run time limit,
when it repeats a pattern after a hint, or when the model profile's
`maxToolRounds` is used up. Filter `ai:executor` for `AI turn got a loop hint`
and `AI turn answers without further tools`; the `reason` is `run_time`,
`loop`, or `tool_rounds`. Frequent `run_time` reasons point to a run time limit
too short for the work, or to slow tools. Frequent `loop` reasons point to a
model that does not follow the tool hints, or to tools that are missing in
these turns. A turn that fails with `The model did not produce a final answer
without tools.` used a model or provider that still emits tool calls when the
request offers none.

See [Loops within a turn](/en/docs/ai/chat-runtime-and-streaming#loops-within-a-turn).

## Shutdown hangs

Find the stop hook that still accepts work or waits on an unbounded task.

Close intake first. Stop readers and schedulers. Drain tracked work. Apply
timeouts to external calls.

See [Scaling and shutdown](/en/docs/operations/scaling-and-shutdown).

## Record the result

When escalating, include:

- deployment and image version;
- application ID and instance count;
- exact route or background source;
- UTC timestamp;
- request or trace ID;
- relevant structured logs;
- the smallest reproducible action.

Remove secrets and personal data.

## Application access checks delay a page

Resource-based app discovery has a four-second overall deadline, four probes
in flight and a one-second limit per app. Entry into one app has an eight-second
limit. A discovery timeout omits that app for the current request; entry failures
return 503 and ask the caller to retry. Confirmed permission denials return 403.
Access decisions are never cached between requests.

Inspect `app-access-probe` logs for `Slow application access probe`. A probe
that takes at least 250 ms records its app ID, hop (`app-core`, `core-owner`,
or `owner`), total milliseconds, outcome, and phase timings for `coreOrigin`,
`registry`, `signing`, `http`, `body`, or `adapter`, as applicable. The HTTP
phase includes connection setup and the remote handler; it does not separate
DNS, TLS, or remote authentication. Signing includes signer preparation and
the signature itself. No credentials, resource IDs, request URLs, or upstream
error payloads are logged.

Each process emits at most one slow summary per app and hop per minute.
`slowProbeCount` includes slow probes suppressed since the previous summary.
`app-access` failures similarly include the app ID and a throttled
`failureCount`. These counters describe observed probes, not unique users.
Compare matching app IDs and hop timings across processes to locate the delay.

## Gustav stops while authoring Code

A message saying that work is repeating or growing too large means the
[Code authoring safety budget](/en/docs/ai/chat-runtime-and-streaming#code-authoring-safety-budget)
ended the turn. The chat shows confirmed completed work, saved drafts and
remaining checks or version saves. The draft was saved at the stop; continuing
checks its current state. Choose **Continue**
(**Weiterarbeiten** in German) to start a new turn; nothing resumes automatically.
If sending fails, the notice offers the same action again. Inspect the failed
check before repeating it.

For diagnosis, filter Core logs by `ai:executor` and
`AI authoring turn reached its safety budget`. The event includes conversation
and turn IDs and one reason: `model_calls`, `input_tokens`, `output_tokens`
(automatic turns only), or `repeated_error`. Inspect provider attempts in the AI usage report. No live
configuration change or model price is needed for this guard.
