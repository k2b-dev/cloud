---
"@k2b/cloud": patch
---

Every agent has exactly one mandate, its permission to act when nobody is signed in. The database writes it with the agent and ends it with the agent. `migrateCloudAgents()` adds it to every agent that has none. Before that, it revokes every other confirmed mandate with the workload type `agent` of `core`, which an earlier release accepted from anybody, and every other mandate of an agent's account. `mandates.*` answer `403` when somebody creates or changes such a mandate, and the database refuses it, too. A mandate with the workload type `agent` of `core` has `policy: null`, like a version of Code. When a person is locked or expires, the mandates of their agents pause. They go on when the person opens the Assistant. An application with an older `@k2b/cloud` refuses a shared agent under its mandate. No part of Cloud calls with such a mandate yet.
