---
"@k2b/cloud": minor
---

`@k2b/cloud/ai` has the types of an agent and `AGENT_KINDS`, the table that says what a personal agent, a team agent and an agent with private chats can have. `migrateCloudAgents()` creates their tables. Core calls it at its start, so an application does not have to. Nothing creates an agent yet.

The database accepts a service account that Core keeps for one named thing of a person, with `owner.kind === "person"`, `access === "owner"` and `kind === null`. If your application decides by `serviceAccount.kind`, ask for `owner` and `access` instead.
