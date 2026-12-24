---
title: Upgrade Files capability callers
navTitle: Files targets
order: 421
updated: 2026-12-08
description: Send explicit storage-root targets to Files.
section: Operations
tags: [capabilities, files, upgrades]
---

# Upgrade Files capability callers

Follow the coordinated upgrade in [Capability targets](/en/docs/operations/capability-targets),
then refresh callers' cached catalogs when upgrading Files.

- Files browsing and organization use a storage-root `filesv2.entry` target.
  Discover it in `bases.list` as `data.items[].ref`. A folder below the root
  cannot replace it (`root_target_required`); put its relative path in input. Copying also requires a destination root in `refs.targetRootId`.

Send `target` and `refs` beside `input` over HTTP or the SDK. Replace Files
copy's `targetBaseId` with the destination ref. Chat and MCP remain flat:
use `entry` for the main target and `targetRootId` for a copy.
Keep contained path values in input. Files checks their containment as well
as current permissions.

Canonical readers, global discovery, and shared file-provider calls retain their
input contracts. Files marks `provider.save` as `code: false`; ordinary file
chooser saves continue to work, and explicit uploads use `content.create` with a
root target. Mandate-backed background streams remain unavailable.

The old Grids capabilities that took a base or table target are gone with the
old Grids; see [Grids cutover](/en/docs/operations/grids-cutover).
