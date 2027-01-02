---
"@k2b/cloud": minor
"@k2b/cloud-product": patch
---

Several people can use the chats of a shared agent. Everybody who may use the agent hears of changes at once. The text in the input, a running answer, an approval, and a question for a secret stay with the person who wrote the message, and limits and costs count for this person. Only they can rate the answer. The notice that an answer is ready goes to them as well. In a private chat it also comes when they may not use the agent any more. It holds a fixed text and a link, and nothing from the chat. Every Action in the chat of a team agent asks with its card. No page creates a shared agent yet, so people notice nothing. [When several people use a chat](https://cloud.k2b.dev/en/docs/ai/chat-runtime-and-streaming#when-several-people-use-a-chat) lists what belongs to whom.

The administration of AI shows no title, no text, and no link of a private chat. The reason and the comment of a feedback stay.

If your application uses `@k2b/cloud/ai`: `personOfRunSql()` names in a query the person for whom a turn or a waiting message runs. `aiConversations.archiveConversation()` throws for a main chat, which cannot be archived. `chatMaySkipCards()` says whether an Action may run in a chat without its card. `core.ai.chat.read` leaves out `message.origin` when the message came from a chat that the reader may not read.
