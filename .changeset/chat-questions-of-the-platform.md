---
"@k2b/cloud": minor
"@k2b/cloud-product": patch
---

`@k2b/cloud/ai` exports two questions about a chat for work without a request. `storedPersonChatAccessSql()` says in a query whether a stored person may use a chat, by the same rule as for a request, and `chatCountsForPersonSql()` names the person for whom a chat counts in usage and reports. When a chat reports to another one while the account of its person is locked or expired, the line now waits. It appears once the account can be used again, unless the chat it goes to was archived or deleted in the meantime.

If the Assistant has a database role of its own, it needs two rights on the tables of the agents. See [Grant access to separate database roles](https://cloud.k2b.dev/en/docs/operations/deployment-upgrades#grant-access-to-separate-database-roles).
