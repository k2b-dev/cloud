---
"@k2b/cloud": minor
---

`GET /api/ai/agents/{agentId}/threads` lists the threads of an agent that the caller may read, a page at a time, with filters, a search, groups and the numbers of the day. `@k2b/cloud/contracts/agent-threads` has its types and `mergeAgentThreads`, which puts the pages together when a thread changes between them. A job also stores when its state last changed. No page shows the list yet.
