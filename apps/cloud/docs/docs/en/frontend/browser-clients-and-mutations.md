---
title: Browser clients and mutations
navTitle: Clients and mutations
section: Frontend
order: 850
description: Call typed application APIs and handle user-initiated writes consistently.
tags: [browser, api, mutations]
updated: 2026-12-25
---

# Browser clients and mutations

Call application JSON APIs through a typed Hono client.

Wrap user-initiated async work in `mutation.create()` so loading, errors,
aborts, retries, and stale results follow one contract.

## Create a typed client

Export the Hono route type from the application server:

```ts
export type InventoryApi = typeof inventoryRoutes;
```

Create the browser client in a browser-safe module:

```ts
import { api } from "@k2b/cloud/browser";
import type { InventoryApi } from "../api";

export const inventoryApi = api.create<InventoryApi>({
  baseUrl: "/api/inventory",
});
```

The client infers route parameters and request payloads. Check `response.ok`
before reading success data.

Without a connection, the request rejects with the browser's `TypeError`. Its
`message` is a sentence in the page's language, so a view can show
`error.message` as it is; the browser's own words are its `cause`. An aborted request keeps its own error.

On a page of the [Cloud app](/en/docs/frontend/mobile-app-pages), the client
also keeps the app session alive. When a request answers `401`, the client
renews the app session through Core and, once the phone has a valid session,
sends the request once more. A `401` means that the server did not apply the
request: the authentication middleware answers it before any route handler
runs, and a route that answers `401` itself must do so before it changes
anything, as described in
[Return expected failures](/en/docs/server/services-and-results#return-expected-failures).
The repeat therefore applies a change at most once. When the phone is no
longer paired, the app opens its pairing view instead. On the web, a `401` is
returned as it is.

On Cloud app pages, pending writes also hold automatic version-update reloads,
including a session renewal and retry. GET reads do not. See
[Pick up updates](/en/docs/frontend/mobile-app-pages#pick-up-updates).

Do not use raw `fetch()` for an application JSON API when its typed route is
available.

## Maintenance and app restarts

Every page built with the Cloud `Layout` watches its same-origin requests for
the gateway's `503` with code `maintenance` or `app_unavailable`. This covers
the typed client and raw `fetch()` alike; there is nothing to opt into. While
the Cloud is in maintenance or the app restarts:

- `GET` and `HEAD` requests stay pending and are sent again once it is over,
  so queries show their loading state, not an error. Requests with the same
  method and address wait as one: a polling query sends nothing more while it
  waits, and every caller gets its own copy of the one answer. At most 64
  addresses wait per page; a further read gets the `503` an action gets. Pass
  an `AbortSignal` as usual; aborting ends the wait with the signal's reason.
- Every other request is an action. The maintenance notice sends it once and
  does not repeat it. It
  answers `503` with the gateway's problem fields and a `message` in the
  person's language that names the reason. Show it as for any failed action,
  such as `prompts.error(error.message)` from your mutation's `onError`. Keep
  the person's input; they press again later.
- A persistent notice on the page says why, and says when it is over. The
  page does not reload.

Code that reads its own `503` answers sees `code` in the body, and in the
`X-Cloud-Unavailable` header also without a body. Branch on it, never on
`title` or `message`. See
[Open pages](/en/docs/operations/maintenance-mode#open-pages) for what people
see.

An individual request can fail while its app remains registered. The gateway
returns `upstream_connection_closed` (`503`), `upstream_timeout` (`504`) or
`gateway_resource_exhausted` (`503`) as problem JSON without
`X-Cloud-Unavailable`. The maintenance notice returns these failures without
holding or repeating the read. Page navigation can still fall back to a full
load after a non-200 page-swap response. Show the failure
and preserve input. A lost response does not prove a mutation failed; check
its outcome before sending it again.

## Run a mutation

```tsx
import { mutation } from "@k2b/stdlib/solid";
import { toast } from "@k2b/ui";

const archive = mutation.create<void, { itemId: string }>({
  mutation: async ({ itemId }, { abortSignal }) => {
    const response = await inventoryApi.items[":id"].$delete(
      { param: { id: itemId } },
      { init: { signal: abortSignal } },
    );
    if (!response.ok) throw new Error("Item could not be archived.");
  },
  onSuccess: () => toast.success("Item archived"),
  onError: (error) => toast.error(error.message),
});
```

`mutate(vars)` starts the operation. `loading()`, `error()`, and `data()` are
reactive accessors. `status()` says where the mutation stands: `idle`,
`pending` while `onBefore` runs, `loading` while the mutation function runs,
then `success`, `error`, or `aborted` for the operation that owns the state.
`settledAt()` is the time of its last end and changes for two equal errors in a
row. Dropped and superseded calls leave these signals unchanged. Every place that reads one mutation shows the same state, no matter which
button, menu item, hotkey, or code started the call.

`abort()` cancels the active operation. An aborted fetch calls `onAbort`, not
`onError`. Both pending and running calls end `aborted` at once, with synchronous
status, `settledAt()`, `onAbort`, and `onFinally`. Late results are discarded, and
the mutation accepts a new call right after `abort()`. In `onBefore`, check the
second argument's `signal.aborted` after every `await` before optimistic changes.

`retry()` repeats the previous variables and context. It does not run
`onBefore` again. If the last accepted call never reached the mutation function,
`retry()` resolves `"dropped"` instead of repeating an older call. `onError`
receives the failed call as its third argument;
`run.retry()` repeats exactly that call, also after other calls ran, which
suits a "Try again" action in a toast. `failure()` holds the same call while
it is how the last call ended.

Pass what a deed is about as variables. The toast of a bound v2 `Button` repeats
the failed call with its variables; it never runs `action` again, so a
selection that changed meanwhile cannot change the target. Read the current
selection in `action` only to build the variables, never inside the mutation
function. Variables and the context of `onBefore` are kept by reference, not
copied: hand over a snapshot that nothing changes later.

A form's save is about the form itself. Its mutation takes no variables and
reads the fields when it runs, and it belongs to the form (or its dialog). A
Retry then sends what the person typed since and never overwrites it with the
older values, and it is refused once the form is gone or hidden. After a
success, close the form only when its fields still say what was sent. Check the fields inside
the mutation too, because a Retry does not run `action`.

A deed that asked first does not ask again on Retry: it repeats exactly the
confirmed target. What must happen after a success, also after a retry, belongs in
the mutation function or `onSuccess`, not behind `await mutate()`.

A mutation outlives the component it was created in: a running call finishes
and its hooks run, so a failure still reaches the list or parent that shows it.
A deed whose follow-up only its own component shows, such as a command that
then reads its outcome, sets `abortOnCleanup: true`: when the component is
disposed, the call is aborted, no signal changes, neither `onSuccess`, `onError`
nor `onAbort` runs (`onFinally` does), and new calls resolve `"dropped"`. Put
that follow-up into `onSuccess`, so it stops with the component.

A deed that each row of a list runs on its own belongs to the list, not to the
row: create it in the list's component with `mutation.keyed`, which gives one
mutation per key and keeps a running call when the row is drawn again:

```tsx
const removals = mutation.keyed((id: string) => ({
  mutation: (_: void, { abortSignal }) => remove(id, abortSignal),
}));
// in the row
<Button mutation={removals(row.id)} action={() => removals(row.id).mutate()}>Delete</Button>;
```

The bound button reports failures and offers retry. Add no `onError` toast to
the same mutation; if another reporter owns the failure, set `failed={false}`
on the button.

A second call while one is `pending` or `loading` is dropped: it runs nothing,
changes no state, runs no hook (also not `onFinally`), and its Promise resolves
`"dropped"`. This guards double clicks, the Enter key in a form, and hotkeys
without a local `loading()` check. When the
newest call must win, as in search as you type, reads that follow a changing
selection or filter, or reloads after a change, create the mutation with
`concurrency: "replace"`. A newer call then starts anyway and a late result
from the older one is ignored. One mutation for many rows drops a click on a
second row while the first one runs; give each row its own mutation, or use
`concurrency: "replace"` when the rows' work is independent, such as
downloads.

`mutate()`, `retry()`, and `run.retry()` resolve with the outcome of this
call: `"success"`, `"error"`, `"aborted"`, `"dropped"`, or `"superseded"`.
`"superseded"` means the function ran, but a newer call replaced it and its result
was discarded; its server work may still have happened, and `onFinally` runs.
After `await`, read the outcome, not `error()` or `data()`, which may describe
another call:

```ts
if ((await archive.mutate(id)) === "success") announce("Archived");
```

In a v2 island, bind the mutation to its button instead of keeping a busy flag:
`<Button mutation={archive} failed={false} action={() => archive.mutate(vars)}>`
is busy while the call runs. The `onError` hook above owns this mutation's
failure toast, so `failed={false}` prevents a second report. Without an
`onError` reporter, omit `failed` so the button reports the failure and offers
retry (see
[The one pattern for v2 islands](/en/docs/frontend/server-backed-island-state#the-one-pattern-for-v2-islands)).
Where a local busy flag remains, release it in `finally` after awaiting the
call, because a dropped call runs no hook. Errors thrown by abort hooks reject
the call's Promise; `abort()` itself returns synchronously without throwing them.

To ask before the work starts, call `cancel()` from the second argument of
`onBefore`. The call ends as `aborted` without `onError` or `onAbort`, and
`retry()` does not repeat it. Ask first, then make optimistic changes, so a
cancel has nothing to undo.

Capture the complete retryable intent before the request starts. Mutation
variables or one-time context must include selected resources, destinations,
the request payload, idempotency keys, and correlation IDs. A retry must not
read a new choice from mutable UI state or reuse an idempotency key with a
different payload.

`onSuccess`, `onError`, `onAbort`, and `onFinally` are synchronous hooks. Their
return values are not awaited. Put work that defines the command outcome in the
mutation function. Track post-write reconciliation separately.

`error()` and `onError` report a failed mutation function or `onBefore` hook. `onSuccess`
runs after `data()` and `loading()` are updated; an error thrown there, or by a
component that renders the result, does not count as a failed write. A render
error reaches the island's boundary
([When an island fails](/en/docs/frontend/islands-and-hydration#when-an-island-fails)),
and `mutate()` and `retry()` reject with the remaining ones. Await `mutate()`
in `try`/`catch` only when the caller must react to such an error.

### Save a text when the person leaves it

A field that saves on blur has three more ways out. The part of the page that
holds it can close while the focus is still inside. A link can take the page
away right after the blur. A reload, a closed tab, and the browser's Back
button take it away without a blur. Handle all of them:

- **Keep the change as plain data** from the first key, together with
  everything the save needs. A component that is closing can no longer read its
  props.
- **Never save during the clean-up of a component.** An editor that is removed
  fires `focusout` in the middle of the clean-up. A save changes signals, and
  that breaks the clean-up: the closed part then stays on the screen. Start the
  save in `queueMicrotask`.
- **Listen to `pagehide`** for the ways out without a blur, and send the change
  there at once.
- **Send the request with `keepalive: true`.** The browser cancels any other
  request when its page goes. It accepts at most 64 KiB for all such requests
  of a page together and rejects one beyond that, so count the bytes and send
  the rest as ordinary requests.
- **Keep the text in the browser until the answer arrives.** Nobody reads the
  answer to a page that is gone. Put the text under
  `userStoragePrefix(userId)` from `@k2b/cloud/browser/user-storage`, which
  signing out clears. The next page of the application compares it with the
  stored one.
- **Send a text that waits behind an earlier save on `pagehide` too.** A queue
  in the page ends with the page, so a text that is only in it is lost.
- **Compare, and never conclude.** The next page cannot know what the server
  did with a save that nobody saw answered. If the person's text stands there,
  forget the kept one. If anything else stands there once the save had its
  time, tell the person in every case: they left before their text was
  confirmed, and this is what stands there now. Offer their text again, and let
  them choose. Do not say that it was not saved or that someone changed it.
  Say "was not saved" only of a text that its own page saw refused or never
  sent. An error of the server or the gateway is not a refusal, because the
  save may have gone through. If the person can no longer open the item, say
  that once with the server's reason, and forget the text.

Save each change once, whichever way out comes first. The open item in Spaces
does this in `createTypedChange`, `sendPastPage`, and `ItemDrafts`.

## Add optimistic state carefully

Every action answers at once, with an optimistic update or a pending state on
the acted element. [Show mutation state](/en/docs/frontend/forms-prompts-and-feedback#show-mutation-state)
decides which one an action gets and when it offers Undo. This section covers
the mechanics.

`onBefore` may return context used by success, error, abort, and finally hooks.
Use it to capture the previous UI state, such as a removed row and its
position, before the optimistic change.

Restore that state on error and abort, in the same place, so the item returns
where the person left it. Restore it only if no later action on the same item
has taken over that state, so an earlier failure never rolls back a newer
choice; then reconcile with the server. Do not optimistically grant
permission, expose new data, or pretend an irreversible action completed.

For an action that offers Undo, Undo either cancels a request that has not
been sent yet or sends a request that reverses the change on the server.
Cancelling an unsent request never makes a hard delete eligible for Undo. Undo
restores the captured state at once, so keep that context until the Undo
notice closes. Treat Undo as its own mutation: reconcile with the server after
it, and if the reversal is refused or fails, show the state the server kept
and an error with the reason.

`optimistic.create()` from `@k2b/stdlib/solid` implements these rules for
changes to fields of server items. Read the server snapshot through
`overlay.apply(items)` or `overlay.item(item)`, and start each change with
`overlay.change(key, patch, action)`. The overlay works as follows:

- Each field belongs to the newest change that set it.
- It sends the changes to one item one after another.
- A saved change stays until a snapshot confirms it, at most 30 seconds.
- A failed change rolls back at once and then calls the required `onError`,
  where the toast names the reason and offers `failure.retry()`.
- `cancel()` takes a change back before the server answers.

Spaces completes and reopens a task in the detail panel this way.

The server remains authoritative. Reconcile the returned resource or reload
the affected server-backed view after success. If that refresh fails, keep
the optimistic result; the write already succeeded.

## Separate query and mutation state

Use a mutation for a user-initiated write or command. Do not use a mutation to
load a server-backed result set.

Start result sets with URL-addressed SSR data and keep them current with an
owner-local query. See
[Server-backed state](/en/docs/frontend/server-backed-island-state).

Do not turn the mutation result into a client-side cache of the application's
domain model.

See [Forms, prompts, and feedback](/en/docs/frontend/forms-prompts-and-feedback)
for presenting the operation.
