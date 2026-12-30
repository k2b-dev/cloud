---
"@k2b/cloud": minor
"@k2b/cloud-product": minor
---

**Breaking:** Projects are gone from Cloud. Chats that were started in a Project stay in the chat list of their owner and answer without the Project: for a new answer, Cloud reads none of its instructions, knowledge, files, or references, and no longer reads its default model. What a chat already holds from its Project stays in the chat, for example the result of an earlier tool call, and only the owner of the chat sees it. A chat also keeps the model of its last answer until somebody chooses another one, even if that was the default model of the Project. As in every chat, its owner must be allowed to use the model. The owner can go on also when they had lost their access to the Project, and nobody else gets access to the chat. The stored Projects, their knowledge, files, links, and grants stay in the database, and you need no migration.

What people notice:

- Administration has no page for Projects any more. An old link opens the start of the AI administration.
- A Skill that a person could use only through a Project is no longer offered to them. Share the Skill directly to give it back.
- A waiting message with a file of a Project is not sent. It keeps its text and says why, already while it waits; after the person edits it, it goes out. A draft with such a file keeps the path of the file as text.
- Cloud no longer retargets the default model of stored Projects when an administrator deletes a model.

If you wrote a script, remove `cld admin ai projects` with all its subcommands.

If you wrote an application or call the API, remove:

- from `@k2b/cloud/ai`: `aiProjects`, `aiProjectsRoutes`, `AiProjectsRoutes`, `AiProject`, `AiProjectAccess`, `AiProjectAdminListItem`, `AiProjectAdminSummary`, `AiProjectFile`, `AiProjectKnowledge`, `AiProjectPermission`, `AiProjectReference`, `AiProjectPromptSnapshot`, `AI_PROJECT_NAME_MAX_CHARS`, `AI_PROJECT_DESCRIPTION_MAX_CHARS`, `AI_PROJECT_INSTRUCTIONS_MAX_CHARS`, `AI_PROJECT_KNOWLEDGE_MAX_CHARS`, `AI_PROJECT_FILE_MAX_BYTES`
- from `aiSkills`: `projectSkills`, `linkProject`, `linkedProjects`, `admin.linkedProjects`, and `projects` in the answer of `loadPublicAiSkill`
- from `aiConversations`: `setConversationProject`, `projectId` in the input of `createConversation`, `projectId` and `unassigned` in the input of `listConversations` and `listConversationsPage`, `expectedProjectId` and `runConfig.project` in the input of `submitChatTurn`
- also from `@k2b/cloud/ai`: `projectId` of `AiConversation` and in `AiCreateConversationInputSchema`, the type `project-file` of `AiDraftContentPart`, the scope `project` of `AiFileLocation`, `project` and `projectToolEnabled` in the input of `composeAiSystemPrompt`, and `projectFiles` in the input of `prepareAiTools` and in the context of a running tool
- `projects` of `AiModelUsage` from `@k2b/cloud/ai` and `@k2b/cloud/shared`, also in the answer of `GET /api/admin/core/ai/models/<id>/usage` and `GET /api/admin/core/ai/variants/<id>/usage`
- from `@k2b/cloud/ai/browser`: `AI_PROJECT_FILE_MOUNT`, and `projectId` in `LaunchAssistantInput` of `launchAssistant`
- from `@k2b/cloud/ai/ui`: the kind `project-file` of `AiComposerAttachment`
- from `@k2b/cloud/ai/solid`: `projectId` in the input of `createConversation` of an `AiChatController`
- from `@k2b/cloud/ai/runtime`: `project` and `expectedProjectId` in the input of `prepareAiChatTurn` and `submitAiChatTurn`, `expectedProjectId` and `runConfig.project` in the input of `enqueueChatMessage`, `enqueueAiChatSend`, and `enqueueAutomationChatMessage`, and the reason `project_unavailable` of `AiConversationCreationError`
- from `@k2b/cloud/ai/tools`: the origin `project` in `CloudAiListFilesOutputSchema`
- from `@k2b/cloud/code`: `chat_changed` in `CodeErrorCode` and `KnownCodeErrorCode`. No call returns this code any more
- the routes below `/api/ai/projects` and `/api/admin/core/ai-projects`, `GET /api/admin/core/ai-skills/<id>/projects`, `PUT /api/ai/conversations/<id>/project`, `GET /api/ai/skills/<id>/projects`, `PUT /api/ai/skills/<id>/projects/<id>`, and `GET /api/ai/skills/project-links/<id>`
- `projectId` when you create or list chats, `unassigned` when you list chats, and the draft part `project-file`. A new chat with `projectId` becomes an ordinary chat; a draft with `project-file` gets `400`
- `project` in the input of `core.ai.chat.create`, which now fails with `BAD_INPUT`, and `chat.project` in the answer of `core.code.chat_binding.read`
- the type `core.ai.project`, also as the target of an account lookup
- `scope: "project"` in the tools `code_files`, `code_file_stat`, and `code_file_copy`
- the tools `search_project` and `read_project_knowledge` and the folder `/project` of the file tools

A key of `core.ai.chat.create` that was used with a Project fails with `IDEMPOTENCY_CONFLICT`. Use a new key.
