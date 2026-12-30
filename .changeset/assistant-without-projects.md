---
"@k2b/cloud-product": minor
---

**Breaking:** Projects are gone from the Assistant and from `cld`. No page, dialog, menu, search result, or command shows a Project any more, neither on the computer nor on the phone. The chats that were started in a Project stay. They stand in the chat list at their place in time, archived ones in the archive, and open with their messages, files, sources, and open questions. An old link to a Project opens the start of the Assistant, and an old link to a chat in a Project opens this chat.

The stored Projects, their knowledge, files, and access are not deleted. The routes under `/api/ai/projects` and `aiProjects` of `@k2b/cloud/ai` still work, and a chat from a Project still gets the instructions of its Project. Both end with a later change.

If you wrote a script, remove `cld assistant projects` with all its subcommands, the option `--project` of `cld assistant` and `cld assistant chats create`, and `/project` in an interactive chat and in `cld acp`. An old call fails in a script; typed in a terminal, `cld assistant projects list` starts a chat with these words, like any other text. The JSON of `cld assistant chats diagnose` no longer names a `projectId`.

If you wrote an application, remove the Query `assistant.project.search`, the type `assistant.project`, and the search tag `assistant-project`. `assistant.chat.search` takes only `assistant.chat` as its scope, and `assistant.chat.read` answers without `project`. A stored reference of the type `assistant.project` stays where it is and shows as not available. The route `/api/assistant/workspace/projects/<id>/context` is removed. The tools `code_files`, `code_file_stat`, and `code_file_copy` take only `scope: "chat"`.
