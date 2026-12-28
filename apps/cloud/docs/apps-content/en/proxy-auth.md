---
title: Proxy Auth
navTitle: Proxy Auth
section: Platform
order: 330
description: Use Cloud groups to control who can open an external service through Traefik.
tags: [proxy-auth, forward-auth, traefik]
updated: 2026-12-28
---

# Proxy Auth

Open the service at its usual address. If Cloud asks you to sign in or
denies access, [check which account and group you need](/en/apps/proxy-auth/guide).
Administrators can [connect a service to Traefik](/en/apps/proxy-auth/automation).

## Understand the Proxy Auth model

A client represents a service or route with its own access rule. People in
any allowed local or FreeIPA group can enter, including people who inherit
membership through a nested group. A program enters only when it acts with all
rights of such a person, such as with their API key. An agent or another
account with rights of its own does not get through.

## How Proxy Auth fits Cloud

Traefik asks Proxy Auth to check the Cloud session and group membership
before forwarding a request. The service still controls what people can
do with its data.

## Related developer documentation

See [request identity](/en/docs/identity/authentication) and
[resource authorization](/en/docs/identity/authorization).

## Deployment requirements

See [deployment requirements](/en/docs/operations/deployment-requirements)
for Proxy Auth and its connection to Traefik.
