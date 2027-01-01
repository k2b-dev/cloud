---
"@k2b/cloud": minor
---

**Breaking:** A recording in a chat, its sound and its text belong to the chat and to the person who spoke. The sound is no file of the chat any more.

- `conversation-dictations` is gone from `AI_INVALIDATION_DOMAINS` and `AiInvalidationDomainSchema`. Use `AiRecordingsChangedSchema` and its type `AiRecordingsChanged` instead. The news comes on the channel `draft` of `/api/ai/live`, next to `AiDraftChanged`, and only to the person's own sessions.
- A dictation in the answers of `/api/ai/conversations/:id/dictations` has no `sourcePath` any more. Use the new routes `GET /api/ai/conversations/:id/recordings`, `GET /recordings/:recordingId/content` and `DELETE /recordings/:recordingId` instead.
- The routes of dictations answer only a person who acts themselves. A program gets `403`. The code is `draft_only_in_person`, unless an earlier check refuses a write with a code of its own. Use `runAiTranscription()` in your own service to make a text from audio.
- New: `readRecordings()` in `@k2b/cloud/ai/server` reads the person's recordings for a page, and `aiRecordingPath()` in `@k2b/cloud/ai/solid` gives a recording a path that `conversationFileSource()` can read, download and delete. `@k2b/cloud/ai` exports the type `AiRecording`.
- An open recording blocks only the input of the person who spoke. If they lose the right to write before the text is there, the text is not stored.

Nothing is converted: recordings from before the update stay files of the chat. How to change over stands in the documentation under "AI and Code migrations", section "A recording belongs to the person who spoke".
