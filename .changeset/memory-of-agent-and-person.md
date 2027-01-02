---
"@k2b/cloud": minor
"@k2b/cloud-product": minor
---

**Breaking:** What an agent learns belongs to the agent and the person. Two agents of one person know different things, and a shared agent with private chats keeps apart what it knows about each person. In the chat of a team, nothing is learned, the model sees no memories, and the `memory` tool is missing. A chat without an agent counts for the default agent of its person.

- **People** keep everything that Gustav has learned about them. The settings of the Assistant and `cld assistant personalization` show what the default agent knows and say its name. Whether Cloud uses memories and whether it learns from chats stay two settings of the person, and each counts for all of their agents. The monthly budget for learning also stays one for all agents. The text of a deleted memory no longer comes back when Cloud learns a new wording for another one.
- **Scripts:** in `GET /api/ai/memories`, each entry has `agent` with the `id` and `name` of its agent. `GET /api/ai/memory-learning-runs` and `GET /api/ai/prefs` have it, too, or `null` while the person has no agent. The preview of the system prompt shows what the default agent knows.
- **Operators:** the first start of Core gives all stored memories, learning runs and observations to the default agent of their person.

If your application uses `@k2b/cloud/ai`: the functions of `aiMemories` that read or change entries and the functions `start` and `list` of `aiMemoryLearningRuns` now take the pair `{ agentId, userId }` instead of the id of a person. Get the default agent of a person with `ensureDefaultAgent({ userId })`, which only works in Core. `aiMemories.listFromConversation(conversationId)` finds the pair of the chat itself. `AiMemory` has the new field `agentId`: add it where you build an entry yourself. The tool of `createCloudAiMemoryTool()` asks the chat, not the account that acts: run it with `conversationId` in its context. If you pass `deps` to `learnAiMemoriesFromPrivateChats()`, return `agentId` with each turn of `listCandidates` and each pattern of `listWorkflowPatterns`. The type of its `decide` now names only `userId`, `conversationId` and `turnId` of the turn: do not rely on anything else. New: the types `AiMemoryView`, `AiUserPrefsView` and `AiMemoryLearningRunPageView`, and `readPrefsOnOpen` in `@k2b/cloud/ai/server`.

How to change over stands in the documentation under "AI and Code migrations", section "What an agent learns".
