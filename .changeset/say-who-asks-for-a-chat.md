---
"@k2b/cloud": minor
"@k2b/cloud-product": patch
---

**Breaking:** Functions of `@k2b/cloud/ai` that take a chat ask themselves whether somebody may use it. Pass `asker` with the authority of the request, or `asker: { storedPersonId }` for work without a request, where you passed `ownerUserId` or `owner`. Before you write in a chat, call `aiConversations.getConversationToUse()`. `getConversation()` no longer answers without an `asker`, and `getConversationUnchecked()` is for a chat that your own work already holds. The types `AiConversationOwner` and `AiConversationOwnerInput` are now `AiChatAsker` and `AiChatAskerInput`. Do not compare `createdByUserId` to find out who may use a chat. In a query of your own, use `chatsOfAskerSql()`. An answer to a choice or a form through `submitChatTurn()` needs the `asker` too. [Say who asks for a chat](https://cloud.k2b.dev/en/docs/reference/migrations-ai#say-who-asks-for-a-chat) lists every change.

A message that waits in a chat while the account of its person is locked or expired stays in the queue and starts when the account can be used again. Before, it started and its answer failed.
