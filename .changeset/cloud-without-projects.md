---
"@k2b/cloud": minor
"@k2b/cloud-product": minor
---

**Breaking:** Projects are gone from Cloud. Chats that were started in a Project stay in the chat list of their owner and answer without the Project: a new answer contains none of its instructions, knowledge, files, references, or its default model. The owner can go on also when they had lost their access to the Project, and nobody else gets access to the chat. The stored Projects, their knowledge, files, links, and grants stay in the database, and you need no migration.

What people notice:

- Administration has no page for Projects any more. An old link opens the start of the AI administration.
- A Skill that a person could use only through a Project is no longer offered to them. Share the Skill directly to give it back.
- A waiting message with a file of a Project is not sent. It keeps its text and says why; the person edits it and sends it again.
- Cloud no longer retargets the default model of stored Projects when an administrator deletes a model.

If you wrote a script, remove `cld admin ai projects` with all its subcommands.

If you wrote an application or call the API, remove:

- from `@k2b/cloud/ai`: `aiProjects`, `aiProjectsRoutes`, `AiProjectsRoutes`, `AiProject`, `AiProjectAccess`, `AiProjectAdminListItem`, `AiProjectAdminSummary`, `AiProjectFile`, `AiProjectKnowledge`, `AiProjectPermission`, `AiProjectReference`, `AiProjectPromptSnapshot`, `AI_PROJECT_NAME_MAX_CHARS`, `AI_PROJECT_DESCRIPTION_MAX_CHARS`, `AI_PROJECT_INSTRUCTIONS_MAX_CHARS`, `AI_PROJECT_KNOWLEDGE_MAX_CHARS`, `AI_PROJECT_FILE_MAX_BYTES`, `aiSkills.projectSkills`, `aiSkills.linkProject`, `aiSkills.linkedProjects`, `aiSkills.admin.linkedProjects`, `aiConversations.setConversationProject`, `projects` in the answer of `loadPublicAiSkill`, and `projectId` of a conversation
- from `@k2b/cloud/ai/browser`: `AI_PROJECT_FILE_MOUNT`
- from `@k2b/cloud/ai/runtime`: `project` and `expectedProjectId` in the input of `prepareAiChatTurn`, and the reason `project_unavailable` of `AiConversationCreationError`
- from `@k2b/cloud/ai/tools`: `projectFiles` in the input of the tool factories
- the routes below `/api/ai/projects` and `/api/admin/core/ai-projects`, `PUT /api/ai/conversations/<id>/project`, `GET /api/ai/skills/<id>/projects`, `PUT /api/ai/skills/<id>/projects/<id>`, and `GET /api/ai/skills/project-links/<id>`
- `projectId` when you create or list chats, `unassigned` when you list chats, and the draft part `project-file`. A new chat with `projectId` becomes an ordinary chat; a draft with `project-file` gets `400`
- `project` in the input of `core.ai.chat.create`, which now fails with `BAD_INPUT`, and `chat.project` in the answer of `core.code.chat_binding.read`
- the type `core.ai.project`, also as the target of an account lookup
- `scope: "project"` in `AiFileLocationSchema` and the tools `code_files`, `code_file_stat`, and `code_file_copy`
- the tools `search_project` and `read_project_knowledge` and the folder `/project` of the file tools
- the error code `chat_changed`

A key of `core.ai.chat.create` that was used with a Project fails with `IDEMPOTENCY_CONFLICT`. Use a new key.
