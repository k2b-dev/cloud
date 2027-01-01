---
title: Public and anonymous access
navTitle: Public access
section: Identity and access
order: 360
description: Expose selected routes without creating another identity or permission model.
tags: [identity, public, anonymous, sharing]
updated: 2026-12-29
---

# Public and anonymous access

See [Who may do what](/en/docs/identity/access-model) for the access model.

Public access needs both an open route and an explicit domain rule.

Opening a route does not make every resource public.

## Choose share access or a public site

A share route exposes a selected resource on the Cloud host and validates its
grant or domain share token in the owning service. A
[public site](/en/docs/build/public-surface) uses `public: true` and
`app.public` on domains assigned to its app. Visitors enter that separate
router without Cloud identity or app access middleware; the app owns their
session and authorization. A site path cannot enter another app's routes.

For one-time sign-in or invitation links, use
[One-time links](/en/docs/identity/one-time-links). A redeemed subject is
app-owned data and never becomes a Cloud principal automatically.

## Allow optional authentication

Use `*` when the same route works for signed-in and anonymous callers:

```ts
import {
  type AuthContext,
  auth,
  respond,
} from "@k2b/cloud/server";
import { Hono } from "hono";

const routes = new Hono<AuthContext>()
  .use("*", auth.requireRole("*"))
  .get("/:id", async (c) => {
    const actor = c.get("actor");
    const accessSubject = actor ? c.get("accessSubject") : null;

    return respond(c, inventory.read({
      id: c.req.param("id"),
      actor: actor ?? null,
      accessSubject,
    }));
  });
```

`requireRole("*")` loads identity when a valid credential is present. It also
allows requests without one.

Anonymous requests have no actor and use `null` as the access subject.

## Allow anonymous callers only

Use `anonymous` for routes such as login pages that should reject an existing
session:

```ts
auth.requireRole("anonymous", auth.redirect("/"));
```

This policy is not a replacement for optional authentication. It rejects
authenticated callers.

## Grant public resource access

A public access entry is:

```ts
const created = await createAccess({
  principal: { type: "public" },
  permission: "read",
});
```

Link the returned access ID to the application resource.

`getEffectivePermission({ subject: null })` matches public entries.

A public grant also matches authenticated callers. Higher direct or group
grants can give a signed-in caller more access.

An `authenticated` principal is different. It matches every signed-in person,
also through a personal API key. It matches neither other service accounts nor
an anonymous request.

### Who gets a public grant

| Caller | What a public grant gives |
| --- | --- |
| A visitor without a sign-in | The level of the grant |
| A person, also through a personal API key | The level of the grant, unless another grant gives more |
| An account of the organization | The level of the grant, unless another grant gives more |
| The account with which an application signs in | The level of the grant, where the application accepts the account |
| An API key at an object, also at an object of another application | `read`, also when the grant allows `write` or `admin`, where the application accepts the key |
| Code | `read`, also when the grant allows `write` or `admin` |
| An account of a person with rights of its own | `read`, also when the grant allows `write` or `admin` |

The scopes of a credential still limit the result. `getEffectivePermission()`,
`getEffectivePermissions()` and permission contexts apply the limit of `read`. A
query that reads the level from the access entry has to apply it with
`buildAccessPrincipalPermission()`; see
[Filter lists in SQL](/en/docs/identity/authorization#filter-lists-in-sql).

## Keep the route and grant aligned

Both conditions must pass:

| Route | Resource grant | Result |
| --- | --- | --- |
| Requires authentication | Public | Anonymous caller is rejected by the route |
| Allows anonymous | No public grant | Service returns forbidden |
| Allows anonymous | Public read | Anonymous caller can read |

The service remains the source of truth for the resource.

For resources that require sign-in, use `AuthenticatedPrincipalSchema` from
`@k2b/cloud/contracts` in grant inputs. It accepts users, groups, service
accounts, and all authenticated identities, but excludes public grants.
Like `PrincipalSchema`, it returns every ID in small letters, so an ID counts the
same in capital and small letters when you compare it with a stored grant.
Skills and Projects use this contract and reject anonymous service access.

## Use a share token when access is link-specific

A public principal makes the resource available to everyone who can discover
its ID.

Use a domain share token when access should depend on possession of a link.
The application owns:

- token generation and hashing;
- expiry and revocation;
- the resource operation allowed by the token.

Carry link tokens in a route parameter and generate them from at least 16
random bytes, encoded as hex or base64url. Logs and gateway telemetry redact
everything below `/share/<app>/` whatever the token looks like. Token URLs
elsewhere, such as calendar feeds and webhooks, are recognized by
[shape](/en/docs/platform/logging) only, so short or word-like tokens can
appear there.

Validate the token in the service before loading protected data.

Do not convert a share token into a Cloud user or session.

## Choose a page prefix

Anonymous HTML needs its own declared route prefix:

```ts
defineApp({
  id: "inventory",
  routes: [
    "/api/inventory",
    "/app/inventory",
    "/share/inventory",
  ],
});
```

`/public/<app-id>` is reserved for framework-owned static assets. A page
registered there is unreachable.

Use `/share/<app-id>` for anonymous-facing pages unless the product has a more
specific public route.

## Protect SSR data

An anonymous SSR page calls services directly.

It must pass either:

- a public grant check with `getEffectivePermission({ subject: null, accessIds })`
  and the operation's required level, or
- the validated domain share token to a share-aware service.

Do not render a resource before that check.

## Check responses

Avoid revealing private resource existence through different error detail.

For a share link, use a single unavailable state when the resource is missing,
the token is invalid, the token expired, or access was revoked.

Continue with [Resource authorization](/en/docs/identity/authorization).
