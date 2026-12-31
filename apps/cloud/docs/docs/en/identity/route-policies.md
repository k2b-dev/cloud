---
title: Route policies
navTitle: Route policies
section: Identity and access
order: 318
description: Choose who may enter an API or SSR route before resolving resource permissions.
tags: [identity, middleware, routes, policies]
updated: 2026-12-26
---

# Route policies

See [Who may do what](/en/docs/identity/access-model) for the access model.

A route policy decides which kind of caller may reach a handler.

It does not decide whether that caller may read or change a resource.

## Send browser mutations from the Cloud origin

Every application started with `app.start()` checks cookie-bearing `POST`,
`PUT`, `PATCH` and `DELETE` requests before dispatching any route. The `Origin`
header must exactly equal the public origin of the stored `app.url` setting.
One exception keeps a page's own forms working: a page served with
`Referrer-Policy: no-referrer` sends `Origin: null` with its native form posts,
so a missing or `null` Origin passes when the browser marks the request
`Sec-Fetch-Site: same-origin`. Pages cannot set that header. WebSocket upgrades
get no such exception: browsers always send their real Origin there. Another origin,
`Sec-Fetch-Site: same-site` or `cross-site`, and a request with neither
`Origin` nor `Sec-Fetch-Site` receive `403 INVALID_ORIGIN`. A client that is
not a browser cannot show where it comes from; it uses a Bearer credential
instead of a cookie. The check covers Core, third-party
apps, logout, sign-out-others, SSR actions and read-only POSTs. Cookie-bearing
WebSocket upgrades require the same origin check before session authentication.
On refusal, the runtime removes session authority. Live sockets receive
`forbidden_origin` and close with `1008`, so clients stop retrying.

Both `session_token` and `pwa_session` trigger the check, even when a cookie
has expired. The check applies before body parsing, including bodyless,
form-encoded, multipart and `text/plain` requests. Consequently, a handler
that reads JSON directly with `req.json()` cannot bypass this boundary by
accepting a simple content type. Keep body validation appropriate to the API;
the origin check also protects routes that intentionally accept other bodies.

Browsers send Origin on same-origin POSTs. For native POST forms, use
`Referrer-Policy: same-origin`: `no-referrer` can make their Origin `null`.
Do not substitute Referer, the request's internal upstream URL, Host or
forwarding headers for the configured public origin.

An explicit Bearer credential uses its own authentication and scope checks.
The runtime removes attached Cloud session cookies before dispatch, so an
invalid Bearer credential cannot fall back to a signed-in browser.

### Declare a protocol that never uses a Cloud session

Use `sessionlessRoutes` only for narrow paths that validate their own
credential, such as a WOPI access token, a signed webhook, a share token or an
OAuth protocol endpoint. Declare public entry separately when the application
has an access policy:

```ts
defineApp({
  // ...the application's declaration
  access: appAccess.signedIn({ publicRoutes: ["/api/inventory/hooks/:token"] }),
  sessionlessRoutes: ["/api/inventory/hooks/:token"],
});
```

On these paths, the runtime removes both Cloud session cookies on **every
method**, before authentication, application access and handler dispatch.
Other cookies, including protocol-specific grants, remain available. The
route must validate its own credential and reject a missing or invalid one;
declaring a path grants no authority. Path templates use Hono's route syntax.
Keep them limited to the protocol endpoints rather than a whole application.

`access.publicRoutes` alone does not bypass the origin guard. Never declare
ordinary account actions, OAuth consent or device approval forms as
sessionless. Existing protocol-specific origin checks still apply, including
the registered authenticator origin for signed app-approval commands.

The separate `app.public` surface on an assigned app domain never receives
Cloud session authority. Its reserved framework entry removes Cloud session
cookies before dispatch, and the public handler strips every Cloud credential cookie.
This does not exempt ordinary `access.publicRoutes`.

The trusted server capability client supplies the canonical Origin when it
forwards a session to Core, including SSR reads carried as POST. The originating
application's runtime has already checked incoming browser mutations. Custom
server transports forwarding session cookies must do the same; use the public
client rather than reconstructing credential forwarding. Forward a session to a
capability action only from a handler reached by a guarded mutation method, never
from a GET or socket handler.

OAuth end-session navigation (`GET /oauth/logout`) displays a confirmation
without changing the session. Its same-origin form submits `POST /oauth/logout`;
the registered post-logout redirect is checked after confirmation.

## Choose a policy

```ts
import { auth } from "@k2b/cloud/server";
```

| Policy | Allows |
| --- | --- |
| `auth.requireRole("authenticated")` | Any resolved actor |
| `auth.requireRole("admin")` | A user-backed actor with the `admin` role |
| `auth.requireRole("admin", "group-manager")` | Either listed role |
| `auth.requireRole("*")` | Authenticated or anonymous requests |
| `auth.requireRole("anonymous")` | Anonymous requests only |
| `auth.requireUser()` | Any actor with a user behind it |
| `auth.requireAccount({ provider, profile })` | A matching user-backed account |

Role arguments use OR logic.

Every authentication policy caps OAuth requests using methods other than GET,
HEAD, or OPTIONS: the token must have `write` or `admin` scope. Otherwise,
Cloud returns `403 FORBIDDEN` before the handler runs. This applies to ordinary
resource routes, administrative routes, and optional authentication alike.
Sessions and personal API keys keep their existing behavior. Resource-bound
API keys retain the scope checks defined by their application.

Mount administrative routes behind `auth.requireRole("admin")`. Role and
OAuth scope checks are independent: a scope never grants an administrator role
or resource permission. Capability Actions and write streams also require
`write` or `admin`, including when forwarded to another application.

Reading administration requires OAuth `read` or `admin` plus the person's
current role. Cloud checks this in the policy itself, so a route declares
nothing for it. The check covers:

- every route whose policy names only `admin`, `group-manager`, or both;
- every path below `/admin`, `/api/admin`, and `/api/<app>/admin`, whatever
  role its policy names.

It also applies to the GET request that opens a WebSocket or an event stream,
and to calls forwarded to another application. A token without the scope
receives `403 FORBIDDEN` with the message `OAuth scope read or admin is required`.
A page with its own `onReject` handles the refusal there.

On all other routes, a token without one of these scopes acts for the person
without the `admin` role: `c.get("user")` and the actor omit it. A token with
`write` alone keeps the role for methods other than GET, HEAD, and OPTIONS. In
a forwarded call, `read`, `write`, or `admin` keeps the role, and the operation
checks which of them it needs. A list that shows administrators more therefore
needs no scope check of its own.

Routine settings mutations accept `write` or `admin` plus the administrator
role. Recovery and credential operations can retain explicit `admin` step-up;
see [CLI administration](/en/docs/operations/cli-administration).

Declare a read-only POST operation explicitly on its route:

```ts
const routes = new Hono<AuthContext>()
  .use(auth.requireRole("authenticated"))
  .post("/search", auth.readOnly, searchHandler)
  .post("/items", createItemHandler);
```

`auth.readOnly` requires `read` or `admin` for OAuth callers. It permits the
transport method; the handler still checks resource permissions and must not
change resources, permissions, credentials, or queued work. Use it for queries,
previews, and downloads. Register it as the first handler on a concrete method and route, never
through `.use()` or on a wildcard path. Nested `.route()` mounts are supported.

Hono represents both `.use()` middleware and `.all()` handlers as ALL routes.
An unmarked ALL handler between authentication and the endpoint therefore keeps the
write requirement, including one interleaved after the read-only declaration. Put common middleware before authentication, or explicitly
mark middleware that only reads, validates, or authorizes with
`auth.readOnlyMiddleware(handler)`. This annotation permits a later read-only endpoint;
it never makes a mutation endpoint read-only. Do not annotate middleware that changes
resource data or creates authority. The read-only endpoint must return its response;
it must not fall through with `next()` into an unrelated handler.

GET, HEAD, and OPTIONS handlers must be read-only. A legacy GET endpoint that
creates authority must explicitly require `auth.requireOAuthScope("write", "admin")`.

`authenticated` includes resource-bound service accounts. Add
`auth.requireUser()` when the handler needs a user.

```ts
const routes = new Hono<AuthContext>()
  .use("*", auth.requireRole("authenticated"))
  .use("*", auth.requireUser())
  .get("/profile", (c) => {
    const { person } = auth.getCaller(c);
    return c.json({ name: person?.displayName });
  });
```

## Require a user-backed actor

Apply `requireRole("authenticated")` before `requireUser()` when a handler needs
a profile, display name, roles, or another user-owned value.

| Request | Stopped by | Default response |
| --- | --- | --- |
| No valid credential | `requireRole("authenticated")` | `401 Authentication required` |
| Resource-bound service account | `requireUser()` | `403 Self-service endpoints require a user-backed actor` |
| User or user-delegated credential | Neither | Continue to the handler |

`requireUser()` alone is not an authentication policy. It returns `403` for
every request without a user, including a request without a valid credential.

## Use computed roles

Roles describe a user at the platform level. Use them for coarse route access,
not resource permissions.

Cloud computes:

| Role | Meaning |
| --- | --- |
| `user` or `guest` | Account profile |
| `ipa` or `local` | Account provider |
| `ipa/user`, `ipa/guest`, `local/user`, `local/guest` | Provider and profile |
| `admin` | Platform administrator |
| `group-manager` | Manages at least one group |

Guest profiles never receive `admin` or `group-manager`.

Roles come from account state and authoritative group membership. They are not
an editable string array.

Concrete roles require a user-backed actor. A resource-bound service account
can satisfy `authenticated`, but it has no user roles.

## Protect API routes

API routes normally use JSON rejections:

```ts
const api = new Hono<AuthContext>()
  .use("*", auth.requireRole("authenticated"))
  .get("/:id", async (c) => {
    return respond(c, inventory.read({
      id: c.req.param("id"),
      actor: c.get("actor"),
      accessSubject: c.get("accessSubject"),
    }));
  });
```

The default status is `401` when no credential resolves and `403` when the
caller fails the policy.

## Protect SSR routes

Use the owning application's SSR rejection policy for browser pages:

```ts
import { ssr } from "../config";

const pages = new Hono<AuthContext>().get(
  "/:id",
  auth.requireRole("user", ssr.access),
  ...inventoryPage,
);
```

`ssr.access` redirects anonymous or expired sessions to login with a safe local
`redirectTo`, including the query string. An authenticated caller who fails the
policy receives a localized HTML `403`, not another login redirect. Both
responses use `Cache-Control: private, no-store`.

The router must already have the usual `middleware.runtime()` and
`middleware.settings()` context. Use the same option for account policies:
`auth.requireAccount({ provider: "ipa", profile: "user", ...ssr.access })`.
For any user-backed actor, combine
`auth.requireRole("authenticated", ssr.access)` with
`auth.requireUser(ssr.access)`.

Create a permission context at page entry and pass it
to the service. Render terminal page errors
with [ssr.error()](/en/docs/frontend/ssr-pages-and-routing#render-page-errors).
Do not use page responses on JSON APIs, downloads, or protocol endpoints.

Redirect rejected callers to a fixed path when needed:

```ts
auth.requireRole("admin", auth.redirect("/"));
```

Explicit `auth.redirect()` and `auth.redirectToLogin` overrides redirect for
both rejection reasons. A custom `onReject(c, reason)` may return a response,
redirect path, or a promise of either. Prefer `ssr.access` for ordinary pages
to avoid a forbidden-page/login loop.

## Match an account type

Use `requireAccount()` only when provider or profile changes the route itself:

```ts
auth.requireAccount({ provider: "ipa" });
auth.requireAccount({ provider: "local", profile: "user" });
```

For ordinary application access, prefer roles and resource permissions. An
account provider is not a resource grant.

Every user has one provider and profile:

| Provider | Profile | Meaning |
| --- | --- | --- |
| `ipa` | `user` or `guest` | FreeIPA-managed account |
| `local` | `user` or `guest` | Cloud-managed account |

Provider identifies who owns the account record. It does not identify the
login method.

## Allow optional identity

`auth.requireRole("*")` tries to resolve a credential and then continues.
Anonymous requests have no actor or access subject.

```ts
const actor = c.get("actor");
const accessSubject = actor ? c.get("accessSubject") : null;
```

See [Public and anonymous access](/en/docs/identity/public-and-anonymous-access)
before exposing a route.

## Repeat resource checks

Route middleware controls entry. Each API and SSR entry passes its own
permission context to the service. The operation requires its level on the
target resource.

SSR pages call services directly, so their entry must resolve independently
of the JSON route. See [Resource authorization](/en/docs/identity/authorization).

## Keep OpenAPI metadata separate

`requiresAuth`, `requiresAdmin`, and related OpenAPI helpers describe security
requirements. They do not run middleware.

Pair the metadata with the real route policy. See
[Typed HTTP APIs](/en/docs/server/http#publish-openapi).
