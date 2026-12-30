---
"@k2b/cloud": minor
"@k2b/cloud-product": minor
---

**Breaking:** Live updates no longer speak of Projects. `projectId` is gone from `AiInvalidationSchema` and `AiInvalidation`, and `project-list`, `project-detail`, and `project-context` are gone from `AI_INVALIDATION_DOMAINS` and `AiInvalidationDomainSchema`. Do not read the field, and remove the three domains from everything that waits for them. A page that stays open during the update loads its data again.

A chat that was started in a Project now behaves like any other chat of its owner in live updates and in learning. What Gustav learned earlier stays. Changes to groups and access no longer send updates about Projects, so they do less work in the database.

The stored Projects and the Project of a chat stay in the database, unchanged, for a later release to convert. Do not delete them.
