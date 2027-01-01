---
"@k2b/cloud": minor
---

**Breaking:** A file that a person attaches to the text in the input of a chat belongs to their draft until they send the message. `AiDraftContentPart` has the new part `{ type: "upload", id, name, mediaType, size }`, also exported as `AiDraftUpload`, and `AiComposerAttachment` has the new kind `upload`. Handle both where you read a draft or the attachments of a composer. The part `file` still names a file that is in the chat already.

- New routes for the person who writes: `GET /api/ai/conversations/:id/draft/files`, and `PUT`, `GET …/content` and `DELETE` for one file. Programs keep `POST /api/ai/conversations/:id/files`, which puts a file into the chat at once.
- Sending moves the files into the chat in the same transaction, each under its final name. A message that waits in the queue brings its files along when it starts.
- `launchAssistant()` puts its files into the draft of the person who clicked. If an upload or the save fails, it removes only the chat that it has just created.
- The chat controller has `uploadFile()`, `draftFileUrl()` and the option `uploadFile`. `draftSaveFailure()` can answer `files_missing`. `aiChatAttachments()` takes `uploadUrl`. New in `@k2b/cloud/ai/ui`: `aiUploadAttachment`, `aiComposerUploads` and `aiComposerImageBytes`.
- The storage limit of a chat also counts the files of drafts and of waiting messages.
- With separate database roles, the Assistant and every application that calls `createAiConversationArtifact()` or `writeAiConversationFile()` needs one more right. The update notes name it.

How to change over stands in the documentation under "AI and Code migrations", section "The files of a draft belong to the draft".
