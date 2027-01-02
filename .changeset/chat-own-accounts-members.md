---
"@k2b/cloud": minor
"@k2b/cloud-product": minor
---

**Breaking:** The member list of a chat says whose account a service account is: the organization's, a person's, an object's, or the one of Code. Only whoever manages the chat sees the name of the person. A paused account says so, and its owner can add it again there. Whoever manages a chat finds their own service accounts when they add people, also before they type a name. If you read `GET /api/chat/conversations/<id>/members` yourself, use `serviceAccountOwner` instead of `serviceAccountKind`. With `ownAccounts`, both principal pickers offer the signed-in person's own service accounts, and `@k2b/cloud/access/ui` exports `accessMessages`.
