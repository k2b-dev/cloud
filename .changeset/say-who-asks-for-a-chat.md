---
"@k2b/cloud": minor
"@k2b/cloud-product": minor
---

**Breaking:** Functions of `@k2b/cloud/ai` that take a chat ask themselves whether somebody may use it. Pass `asker`, with the authority of the request or with `{ storedPersonId }` for work without a request, where you passed `ownerUserId` or `owner`, and do not compare `createdByUserId`: a chat names its agent now, and this field and `createdByServiceAccountId` are gone. [Say who asks for a chat](https://cloud.k2b.dev/en/docs/reference/migrations-ai#say-who-asks-for-a-chat) lists every function and type that changes.

In the result of `core.ai.chat.read`, `message.origin` can be missing now. It is missing when the message came from a chat that the reader may not read. Check it before you use it, also in Code.
