---
"@k2b/cloud": minor
"@k2b/cloud-product": patch
---

When a person loses access to an agent, their open window shows nothing more of its chats, also in the middle of an answer. The page says that they have no access any more, and offers the way to their own agent. A text or a recording that they have not sent stays with them, to copy, save, or discard, and the page names the files that were not sent. When they get the access back, the chat opens again with everything that was written meanwhile. [When a person loses access](https://cloud.k2b.dev/en/docs/ai/chat-runtime-and-streaming#when-a-person-loses-access) says how long this can take.

In the chat of a shared agent, only the person who wrote a waiting message can change it, take it back, or send it now. They can remove it, and so can whoever manages the agent. A message that a program wrote for you can be taken back into your input as well. What Code wrote stays as it is: you can send it now or remove it in your own chat, but not change it. If a message was not sent, the page says what to do only to whoever can edit it or send it again, and everybody else reads "Not sent". The reasons and the comment of a rating go only to the person who rated and to the administration of AI.

If your application uses `@k2b/cloud/ai`: a waiting message of `GET /api/ai/conversations/:id/queue` has the new fields `mayEdit`, `maySend`, and `mayRemove`. `createAiChatController()` has the new `ended()` and `hasEnded(id)`, and it holds nothing of a chat that ended for its person.
