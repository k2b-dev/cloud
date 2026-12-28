---
title: Mail draft writing leases
navTitle: Mail draft writing leases
section: Operations
order: 1199
description: Offline draft recovery and person-owned writing reservations for Mail lock drafts.
tags: [mail, upgrade, collaboration]
updated: 2026-12-28
---

# Mail draft writing leases

Mail's lock mode reserves a draft when someone starts editing. Shared editing
is the default from Cloud 0.77; see
[Collaborative drafts](mail-collaborative-drafts.md#upgrade-and-switch-back-to-lock)
for switching a mailbox back to lock permanently. Reading a lock draft
does not acquire a lease. One person's tabs, popouts, and devices share the
lease, and so do the programs that act with all of their rights, such as a
personal API key. Revision checks still protect concurrent edits from that
person. Permission checks stay unchanged.

An explicit takeover makes the caller the holder. The token of the previous
holder ends, also when it was a program of the same person. That program can ask
again and then shares the lease with its person. `own` in the lease says whether
it belongs to the caller, and `holder` names who took it.

Mail prepares both the writing-lease mutex and the lease-state mutex during
startup, before starting its workers or accepting requests. If NATS cannot
provision either mutex, startup fails; the first editor no longer provisions
these lock resources. Lease IDs, lifetimes, and retry policies are unchanged.

The heartbeat interval remains 10 seconds and the server lease lasts three
heartbeats (30 seconds). A browser stops renewing after one heartbeat without
input or when its tab is hidden. An idle reservation therefore expires within
40 seconds of the last input; a hidden tab's reservation expires within 30
seconds. Other active tabs belonging to the same person can keep it alive.
Opening suggestions does not reserve the draft.

When several of one person's editors share a reservation, closing one editor
leaves it to expire through the heartbeat contract. It cannot release the
reservation beneath another active editor. A renewed or shared acquisition
receives the full lease lifetime.

A failed heartbeat keeps the local editor writable. The save status distinguishes
pending input, device storage, and confirmed server storage. On reconnect, Mail
uses the original revision and never replaces another writer's text silently.
When someone else holds the lease, local input remains available for copying
and explicit recovery. A conflicting save creates a recovery copy. Local
journals retain their existing 24-hour expiry and account isolation.

The writing-lease behavior itself needs no migration or environment variable.
Deploy Mail with its matching browser assets. Older open clients keep their previous
heartbeat behavior until reloaded. Shared Yjs draft mode is unchanged.
