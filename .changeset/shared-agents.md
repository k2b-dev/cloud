---
"@k2b/cloud": minor
"@k2b/cloud-product": minor
---

An agent can belong to a team instead of a person. No page creates one yet, so people notice nothing. Such an agent has a service account of its own and goes on when people leave. The database keeps at least one person or group with "Manage" at it.

`cld admin agents` is back with another meaning: it now manages agents, and no longer service accounts. For those, use `cld admin service-accounts`. `cld admin agents list --unmanaged` shows the shared agents that nobody who can sign in manages, and `cld admin agents add-manager <agent> --user <person> --yes` lets one person manage such an agent. Every use stands in the audit log.

`serviceAccounts.delete()` answers `SERVICE_ACCOUNT_OF_AGENT` (409) for the account of an agent, because this account ends with its agent. Before, it threw an error of the database.

`lockAccessMutationAuthority()` has two new options. `holdsRows` is for a transaction that must lock its target first, and `deletesAccount` for one that deletes a service account.
