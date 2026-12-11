---
title: Identity and access
navTitle: Overview
section: Identity and access
order: 300
description: Separate credential, route, and resource decisions in an application.
tags: [identity, authentication, authorization]
updated: 2026-10-10
---

# Identity and access

See [Who may do what](/en/docs/identity/access-model) for the access model.

Cloud owns accounts, sessions, credentials, roles, groups, and permission
primitives so every installed application receives the same caller model. Your
application remains the authority for its own resources and domain operations.

That split matters most for independently deployed applications: they can
trust Cloud to establish an identity without giving Cloud enough information
to decide whether that identity may read or change an app-owned resource.

Keep these boundaries separate on every request:

| Boundary | Question | Owner |
| --- | --- | --- |
| Authentication | Is the credential valid, and who acted? | Cloud authentication |
| App access | May this identity use the application? | Application declaration, evaluated by Cloud |
| Route policy | May this kind of caller enter the route? | Application middleware |
| Resource authorization | May this caller perform this operation on this resource now? | Application entry, then a required PermissionSet in services |

A valid login does not grant access to every resource. A route role does not
replace a resource permission check. Each API, SSR, capability, CLI-over-HTTP, job or workflow entry resolves a
`PermissionSet` once and passes it to the shared domain service. Lists keep
filtering records in SQL; services preserve database and transaction invariants.

## Continue by task

| Task | Page |
| --- | --- |
| Understand the access model | [Who may do what](/en/docs/identity/access-model) |
| Understand the actor and access subject | [Request identity](/en/docs/identity/authentication) |
| Assign local Linux attributes and backfill existing accounts alongside FreeIPA | [Linux identities](/en/docs/operations/linux-identities) |
| Choose who may use an application | [App access](/en/docs/identity/app-access) |
| Decide who may enter a route | [Route policies](/en/docs/identity/route-policies) |
| Check access to one domain resource | [Resource authorization](/en/docs/identity/authorization) |
| Create a credential for one resource | [Resource API keys](/en/docs/identity/resource-api-keys) |
| Send a single-use sign-in or invitation link | [One-time links](/en/docs/identity/one-time-links) |
| Show a person's or agent's picture, or let them change it | [Profile pictures](/en/docs/identity/profile-pictures) |
| Integrate an OAuth client | [OAuth](/en/docs/identity/oauth) |
| Understand how a person approves an Action | [Action approvals](/en/docs/identity/approvals) |
| Pair a shared device and authorize a customer visit | [App-PWA sessions](/en/docs/identity/app-pwa-sessions) |
| Allow a route without a session | [Public access](/en/docs/identity/public-and-anonymous-access) |

OAuth and API keys change how Cloud establishes the actor; they do not create a
second authorization model. Public access likewise opens only the route and
resources the application explicitly makes public.
