---
"@k2b/cloud": minor
"@k2b/cloud-product": patch
---

Code of a person writes only into chats of agents that belong to this person alone. In a chat of a shared agent Cloud refuses it with `chat_of_shared_agent` and a sentence that names the rule. Code that Gustav creates in such a chat starts without a chat, and its page asks for one. No page creates a shared agent yet, so people notice nothing.

If your application uses `@k2b/cloud/ai`: `chatsOfAskerSql()` and `storedPersonChatAccessSql()` take `ownAgentOnly`, which leaves out the chats of shared agents.
