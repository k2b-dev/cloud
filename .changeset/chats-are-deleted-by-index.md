---
"@k2b/cloud": patch
---

`migrateCloudAgents()` builds an index for every column that refers to a chat, or to something that is deleted together with it. So the removal of a person or an agent with many chats no longer reads whole tables for each chat.
