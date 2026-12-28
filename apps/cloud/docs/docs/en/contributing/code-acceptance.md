---
title: Code acceptance
navTitle: Code acceptance
section: Contributing
order: 1317
description: Verify Code lifecycle behavior and text FileRefs with in-process acceptance and the production workerd runner.
tags: [contributing, code, testing]
updated: 2026-12-06
---

# Code acceptance

`apps/cloud/services/core/src/code/acceptance.integration.test.ts` contains the C25
acceptance expectations for Code Phase 0+1. Run it through the repository
runner with the test infrastructure described in [Testing](/en/docs/contributing/testing):

```sh
bun run test --integration --filter src/code/acceptance.integration
```

The suite requires `CLOUD_TEST_DATABASE_URL`, `CLOUD_TEST_NATS_SERVERS` and
`CLOUD_TEST_VALKEY_URL`. It uses a disposable migrated database and isolated
NATS namespaces. All people, addresses, credentials and documents are fictional.
No application stack or external mailbox is needed.

The story covers Lea checking resource Code for `rechnung@beispiel.test`,
Ben activating it, a Monday schedule creating a Space task, and personal Code
creating a mail draft. It asserts the operation review, ordered calls,
idempotency, an update-only version, access removal and cleanup after mailbox
deletion. Target managers grant or revoke access through normal sharing;
re-activation never restores a revoked share. The real Code page model shows
refusals from failed call history. The fixture uses `Sp4kd2` for the conceptual `sp_4kd2`, following
Spaces' six-character public ID contract.

Additional assertions cover a foreign Space shared with all signed-in people,
a phone activation attempt with otherwise valid browser authority, and a
version-bound credential whose value is echoed by an HTTP fixture or included
in its thrown error. The HTTP version goes through the CLI/chat authoring
service, which selects the current credential bindings and reruns the real
checker before saving. Personal Code also needs internet approval: the suite
asserts rejection before approval, the declared origin and policy row in the
saved version, and the policy-free version entry created by activation.

Two production Runner supervisors share Core's real Postgres and NATS
coordination. The suite delivers controlled `runNow` ticks and ignores unrelated
wall-clock cron arrivals. Each supervisor has one slot. A barrier and per-supervisor run
IDs prove that each executes one of the two scheduled runs. The same two
supervisors remain running for the repeat, update, revoked-access and HTTP
attempts. The checker runs through its native isolation launcher. Only fixture source is imported
by the in-process execution engine; the separate Runner isolation tests own
workerd confinement. Provider delivery and external HTTP responses stay in
process. Action delivery uses the real invocation middleware, signature
verification, current mandate resolution and domain services. Owner titles use
the signed, read-only owner projection. Catalog and person-reader transport is
replaced by direct fixture delivery; its network authentication is outside this
suite. Core's call bridge and app proof verification execute.

These are acceptance expectations, not a record of a successful run. A passing
integration job on the combined branch is required before accepting the slice.

## Text files in the production runner

`apps/cloud/services/core/test/code-file-runtime.acceptance.ts` runs the built production
runner in Docker with workerd. Run this explicit probe on a test machine with
Docker and the production `cloud-code-runner` AppArmor profile loaded in enforce
mode; see [Code runner](/en/docs/operations/code-runner). It needs the same
`CLOUD_TEST_DATABASE_URL`, `CLOUD_TEST_NATS_SERVERS` and `CLOUD_TEST_VALKEY_URL`
as the integration suite. The database must have the test-only name required
by the shared test fixtures. No application stack is needed.

From the repository root:

```sh
bun --no-env-file --cwd apps/cloud/services/core test ./test/code-file-runtime.acceptance.ts
```

The probe builds the production image from the checkout, enrolls its own runner
key and uses a private internal Docker network. Core authoring, checking,
approval, activation and the signed bridge execute against the test services;
the sandbox uses the compiled Core file provider over signed HTTP. No fixture
engine substitutes for workerd.

It checks `core.file.text.fromText.v1` with UTF-8 XML, including the optional
charset, exact stored bytes and FileRef metadata. It also checks media-type
refusals for SVG, HTML and binary content, the normal Code call-input ceiling,
and identity and single-use rules in the provider cache. The latter assertions
inspect the cache separately; they do not redeem a run-bound FileRef after its
run ends. A passing run requires the container to exit with status 0 and cleans
up its container, network, servers, database fixture and temporary key directory.

It also writes a file of 40 MiB in pieces with the default memory of a script,
hands it to a fictional importing app and compares the hash. It prints the
highest memory of the script process and of Core. A generator that throws and one
that never ends must leave no reference and no pieces.

The probe stays outside automatic test discovery because Docker and the loaded
AppArmor profile are additional prerequisites. It does not replace the ordinary
Core integration suite or the Runner isolation tests.

## Grids invoice preparation in the production runner

`apps/cloud/services/core/test/grids-code-runtime.acceptance.ts` uses the same Docker and
AppArmor prerequisites. It additionally requires `CLOUD_TEST_RSQL_URL` and
`CLOUD_TEST_GOTENBERG_URL`. Run it from the repository root:

```sh
bun --no-env-file --cwd apps/cloud/services/core test ./test/grids-code-runtime.acceptance.ts
```

The probe uses real Grids services and signed capability transport. Code
calculates VAT from saved events, stops its own event chain and prepares a draft
invoice with generated PDF and XML FileRefs. It checks stored file content,
manual pause, revoked target access and unchanged records after refusals.

Finalisation remains a person's action. A Code version declaring
`record.finalize` is refused with `code_unattended_forbidden` before it is
installed. The probe checks that refusal leaves the active version, record and
history intact. It then checks `NUMBER_CHANGED` on the person's finalisation
path and finalises the same draft with the current number. It does not bypass
the asking-action policy to execute finalisation through Code.
