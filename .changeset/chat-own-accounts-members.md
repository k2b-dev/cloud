---
"@k2b/cloud": minor
"@k2b/cloud-product": minor
---

The member list of a chat says whose account a service account is: the organization's, a person's, an object's, or the one of Code. Only whoever manages the chat sees the name of the person. A paused account says so and shows no level. If the account is active, its owner can add it again there while they manage the chat. Whoever manages a chat finds their own service accounts when they add people, also before they type a name. A guest does neither. If you read `GET /api/chat/conversations/<id>/members` yourself, use `serviceAccountOwner` instead of `serviceAccountKind`, which goes with the next major version. The answer of `POST /api/chat/conversations/<id>/members/preview` has the new optional field `renewed`, the IDs of the paused accounts that get access again. With `ownAccounts`, both principal pickers offer the signed-in person's own service accounts, and `@k2b/cloud/access/ui` exports `accessMessages`.
