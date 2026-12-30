---
"@k2b/cloud": patch
---

`migrateCloudAgents()` also creates the table for jobs of agents. The tables of waiting messages and turns get an empty column that can point to a job of the same chat. A job belongs to the agent of its chat, and a chat that has an agent keeps it. Core calls it at its start, and nothing creates a job yet.
