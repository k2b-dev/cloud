---
title: Upgrade Core group inheritance
navTitle: Group inheritance
section: Operations
order: 1261
description: Roll out transactional inheritance for Core groups while older applications remain running.
tags: [operations, upgrade, identity, groups]
updated: 2026-12-02
---

# Upgrade Core group inheritance

Core stores the reachable pairs of local groups in
`auth.core_group_closure`. Reads join current user or service-account
memberships to these pairs. Removing a membership therefore removes its
inherited rights immediately, without a separate refresh.

Start the upgraded Core and wait for setup to finish before starting the
remaining upgraded applications. Older versions can keep running during
setup and against the new schema: database triggers maintain the pairs for
their writes too. No column is removed or renamed. FreeIPA keeps its existing
membership readers, projection and graph; this migration stores no FreeIPA
group pairs.

## If setup cannot finish

Installation takes a write-blocking lock on the group and nesting tables;
ordinary reads continue. Lock acquisition waits at most two seconds. Each
setup statement has a ten-second timeout. The initial backfill also has a
ten-second total budget and processes one ancestor per statement. A traversal
stores each reachable group once, regardless of how many paths lead to it.
Setup and backfill commit together. On failure, both roll back; there is no
partially populated closure for applications to read.

An existing local cycle stops setup with `Local group nesting cannot create
cycles`. Keep the older Core serving, inspect the relationships in the group
administration view and remove the unintended nesting before retrying. Do not
remove a relationship automatically: it can carry permissions.

Existing nesting between different providers also stops setup. Inspect and
repair those relationships before retrying; nesting belongs within one
provider tree.

A lock timeout or exhausted backfill budget also stops setup. Inspect active
group writers, graph size and database latency before retrying. A later
successful startup preserves the completed closure and does not backfill again.

## Concurrent writes

Core structural writers update one transaction-scoped database row before
checking or maintaining paths. Inserts add the affected ancestor/descendant
pairs. Removing an edge rebuilds the affected ancestors, preserving alternate
paths; rewiring edges or deleting a group rebuilds the remaining local graph. Changes roll back
with the transaction. User and service-account memberships are read live and
need no duplicated membership projection.

Transactions using repeatable-read isolation can receive PostgreSQL `40001`
when another structural writer committed after their snapshot. Retry the
whole transaction with a fresh snapshot. Normal database deadlock handling
also applies to overlapping row locks. A rejected writer cannot commit a
cycle or stale paths.
