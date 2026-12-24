---
title: API Docs
navTitle: API Docs
section: Platform
order: 340
description: Find the HTTP operations and schemas available on your Cloud installation.
tags: [api-docs, openapi, cli]
updated: 2026-12-21
---

# API Docs

Use [API Docs](/en/apps/api-docs/guide) to check what your installation
runs today, including third-party apps. Use the [Fibel API reference](/en/apps/api)
to browse the contracts shipped with this version of Cloud.

Choose an operation and select **Reference** to inspect its contract.
Select **TypeScript** or **cURL** to copy an example. Replace `cloud.example`,
the sample values and any file paths before running it. For a bearer
token, set `CLOUD_TOKEN` in your own environment. The reference never
asks for a credential or sends the example to your installation.

## Understand the API Docs model

Each source is one app's OpenAPI document. An operation pairs a method
with a path. Its schemas describe the inputs and possible responses.
You can [export the document](/en/apps/api-docs/automation) for a client
generator or a contract test.

## How API Docs fits Cloud

API Docs lists registered sources available to you. Each app owns its
contract and checks access when you call it. Seeing an operation in the
reference gives you no additional permissions.

## Related developer documentation

[Document a typed HTTP API](/en/docs/server/http), publish its location in
[the app definition](/en/docs/build/define-app) and set
[route policies](/en/docs/identity/route-policies) for access.

## Deployment requirements

See [deployment requirements](/en/docs/operations/deployment-requirements)
for app registration and startup checks.
