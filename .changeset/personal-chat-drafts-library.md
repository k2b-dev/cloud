---
"@k2b/cloud": minor
---

**Breaking:** The text in the input of a chat belongs to the chat and to the person who writes it. The field `AiConversation.draft` is gone, and so is the address `GET /api/ai/conversations/:id/submission/:draftRevision`. Only a person who acts themselves reads and saves their text, with `GET` and `PUT /api/ai/conversations/:id/draft`.

- Every message to `POST /api/ai/conversations/:id/turns` now carries a `key` that the sender chooses. A program sends its text as `content`. A client in which the person signs in, such as `cld`, joins the queue with `queue: true` instead of `queueId`. A program with an API key cannot join the queue any more and gets `409` with the code `queue_person_only`. Its messages that already wait during the update are still sent. Ask with `GET /api/ai/conversations/:id/sends/:key` what became of a message.
- A program can no longer save a draft, insert a dictation into it, or create a chat with a `draft`. The first message of a chat at a place is sent after the chat was created.
- `AiSendMessageInputSchema` replaces `AiSubmitConversationDraftInputSchema`. `aiConversations.saveDraft` and `aiConversations.getDraftSubmission` are gone. `createConversation` takes `draft: { authority, content }`, `createPlaceConversation` takes no `draft`, and `submitChatTurn`, `prepareAiChatTurn`, `submitAiChatTurn` and `enqueueChatMessage` take `draft: { authority, revision }` and `sendKey` instead of `expectedDraftRevision`. A message has `meta.sendKey` instead of `meta.submittedDraftRevision`.
- The chat controller has `draft()`, `draftOf()`, `loadDraft()`, `knowDraft()`, `ownDraftRevision()` and the option `initialDraft`. `send` and `queueMessage` take `besideDraft` and `sendKey`. `uncertainSubmissions()` has the key of a message instead of a version, `retrySubmission()` can answer `refused`, and `draftSaveFailure()` can answer `not_allowed`.
- Without `expectedDraftRevision`, `saveDraft`, `send` and `queueMessage` of the chat controller build on the version that the page knew at the call. A text that another device stores while they wait, or that the page has not read yet, is a conflict now, and `error()` says so. Before, they replaced it.
- New: `readDraftOnOpen` in `@k2b/cloud/ai/server`, `AiDraftChangedSchema` in `@k2b/cloud/ai/live-events`, the channel `draft` of `/api/ai/live`, and `LiveViewer.inPerson`.
- Core turns the texts that are stored at the chats into drafts when it starts for the first time. Your application has nothing to do for this.

How to change over stands in the documentation under "AI and Code migrations", section "The draft belongs to a chat and a person".
