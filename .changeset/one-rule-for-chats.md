---
"@k2b/cloud": patch
---

`migrateCloudAgents()` adds two empty columns to the table of chats, for the agent and the person of a chat. `buildConcurrentIndexesInBackground()` builds the indexes of one table one after another when several migrations of the same process ask for them. The later ones no longer wait 30 seconds or more.
