---
title: AI and Code migrations
navTitle: AI and Code migrations
section: Reference
order: 1254
description: Apply the ai and code migrations required by the deployed release.
tags: [deprecations, migrations, compatibility]
updated: 2027-01-02
---

# AI and Code migrations

Continue from [Deprecations and migrations](/en/docs/reference/deprecations-and-migrations).

## Projects are gone

**Breaking:** Cloud has no Projects any more. Chats that were started in a Project stay in the
chat list of their owner and answer without it: for a new answer, Cloud reads no instructions,
knowledge, files, or references of the Project, and it no longer reads its default model. The owner can
go on also when they had lost their access to the Project. Nobody else gets access to the chat.

What a chat already holds from its Project belongs to the chat and stays, for example the result of an
earlier tool call. The model still gets it as part of the history, and only the owner of the chat sees it.

A chat also keeps the model of its last answer until somebody chooses another one, even if that was the
default model of the Project. This is the same in every chat: a message that names no model, an alarm, and
a message from a Code go on with that model. If the owner of the chat may not use it, the message is
refused and the alarm counts as missed. If the model was deleted, Cloud uses the class the person chose,
or else Balanced, and says so in the chat.

The stored Projects, their knowledge, files, links and grants, and the Project of a chat stay in the
database, in `ai.projects`, the tables `ai.project_*`, and `ai.conversations.project_id`. A later release
converts them, so do not delete them. Until then, nothing in Cloud reads or changes them, and you need no
migration. When Core starts, it removes the database triggers that sent live updates about Projects, also
those on `auth.access`, `auth.user_groups_v2`, and `auth.group_groups_v2`. If an older Core starts again, it
puts them back, and the next start of a current Core removes them.

Remove these from your scripts and applications:

| Removed | What to do |
| --- | --- |
| `cld assistant projects …`, `cld admin ai projects …` | Remove the call. There is no other command for it. |
| `--project` of `cld assistant` and `cld assistant chats create` | Remove the option. Put instructions that you reuse into a Skill. |
| `/project` in an interactive chat and in `cld acp` | Nothing to do. |
| Query `assistant.project.search` and search tag `assistant-project` | Remove the call or the search context. |
| Types `assistant.project` and `core.ai.project` | Remove them as a scope of `assistant.chat.search` and `openGlobalSearch`, and as the target of an account lookup. A stored reference shows as not available. |
| `project` in the answer of `assistant.chat.read`, `projectId` in the JSON of `cld assistant chats diagnose` | Do not read the field. |
| `scope: "project"` in `code_files`, `code_file_stat`, and `code_file_copy` | Use `scope: "chat"`. |
| Tools `search_project` and `read_project_knowledge`, folder `/project` of the file tools | Attach the file to the chat, or put the text into a Skill. |
| `project` in the input of `core.ai.chat.create` | Leave it out. With `project` the call fails with `BAD_INPUT`. |
| `chat.project` in the answer of `core.code.chat_binding.read` | Do not read the field. |
| Error code `chat_changed` of a Code call | No call returns it any more. |

These HTTP routes and fields are gone:

| Removed | What to do |
| --- | --- |
| `/api/ai/projects` and everything below it | Remove the call. |
| `/api/admin/core/ai-projects` and everything below it | Remove the call. |
| `PUT /api/ai/conversations/<id>/project` | Remove the call. |
| `GET /api/admin/core/ai-skills/<id>/projects` | Remove the call. |
| `projects` in the answer of `GET /api/admin/core/ai/models/<id>/usage` and `GET /api/admin/core/ai/variants/<id>/usage` | Do not read the field. |
| `GET /api/ai/skills/<id>/projects`, `PUT /api/ai/skills/<id>/projects/<id>`, `GET /api/ai/skills/project-links/<id>` | Share the Skill directly. |
| `GET /api/assistant/workspace/projects/<id>/context` | Remove the call. |
| `projectId` when you create a chat | Leave it out. Cloud ignores the field and creates an ordinary chat. |
| `projectId` and `unassigned` when you list chats | Leave them out. |
| `projectId` of a conversation | Do not read the field. |
| Draft part `project-file` | Leave it out. A request with it gets `400`. |

And these exports of `@k2b/cloud`:

| Entry | Removed |
| --- | --- |
| `@k2b/cloud/ai` | `aiProjects`, `aiProjectsRoutes`, `AiProjectsRoutes`, `AiProject`, `AiProjectAccess`, `AiProjectAdminListItem`, `AiProjectAdminSummary`, `AiProjectFile`, `AiProjectKnowledge`, `AiProjectPermission`, `AiProjectReference`, `AiProjectPromptSnapshot`, `AI_PROJECT_NAME_MAX_CHARS`, `AI_PROJECT_DESCRIPTION_MAX_CHARS`, `AI_PROJECT_INSTRUCTIONS_MAX_CHARS`, `AI_PROJECT_KNOWLEDGE_MAX_CHARS`, `AI_PROJECT_FILE_MAX_BYTES` |
| `@k2b/cloud/ai` | `aiSkills.projectSkills`, `aiSkills.linkProject`, `aiSkills.linkedProjects`, `aiSkills.admin.linkedProjects`, and `projects` in the answer of `loadPublicAiSkill` |
| `@k2b/cloud/ai` | `aiConversations.setConversationProject`, `projectId` in the input of `aiConversations.createConversation`, `projectId` and `unassigned` in the input of `aiConversations.listConversations` and `aiConversations.listConversationsPage`, `expectedProjectId` and `runConfig.project` in the input of `aiConversations.submitChatTurn` |
| `@k2b/cloud/ai` and `@k2b/cloud/ai/browser` | `projectId` of `AiConversation` and the type `project-file` of `AiDraftContentPart` |
| `@k2b/cloud/ai` | `projectId` in `AiCreateConversationInputSchema`, the scope `project` of `AiFileLocation`, `project` and `projectToolEnabled` in the input of `composeAiSystemPrompt`, `projectFiles` in the input of `prepareAiTools` |
| `@k2b/cloud/ai` and `@k2b/cloud/shared` | `projects` of `AiModelUsage`, also in the answer of `aiModelUsage` from `@k2b/cloud/ai/admin` |
| `@k2b/cloud/ai` and `@k2b/cloud/ai/tools` | `projectFiles` in the context that Cloud passes to a running tool |
| `@k2b/cloud/ai/tools` | The origin `project` in `CloudAiListFilesOutputSchema` |
| `@k2b/cloud/ai/browser` | `AI_PROJECT_FILE_MOUNT`, and `projectId` in `LaunchAssistantInput` of `launchAssistant` |
| `@k2b/cloud/ai/ui` | The kind `project-file` of `AiComposerAttachment` |
| `@k2b/cloud/ai/solid` | `projectId` in the input of `createConversation` of an `AiChatController` |
| `@k2b/cloud/ai/runtime` | `project` and `expectedProjectId` in the input of `prepareAiChatTurn` and `submitAiChatTurn`, `expectedProjectId` and `runConfig.project` in the input of `enqueueChatMessage`, `enqueueAiChatSend` and `enqueueAutomationChatMessage`, and the reason `project_unavailable` of `AiConversationCreationError` |
| `@k2b/cloud/ai` and `@k2b/cloud/ai/live-events` | `projectId` in `AiInvalidationSchema` and `AiInvalidation`, and `project-list`, `project-detail`, and `project-context` in `AI_INVALIDATION_DOMAINS` and `AiInvalidationDomainSchema` |
| `@k2b/cloud/code` | `chat_changed` in `CodeErrorCode` and `KnownCodeErrorCode` |

Remove the three domains from everything that waits for them, and do not read `projectId`. The schema
refuses an update of the other release. If you use `liveConnection()` with it, it then calls `resync`, so a
page that stays open during the update loads its data again instead of missing a change.

Learning treats a chat that came from a Project like any other chat. What it learned earlier stays, and
it does not learn a turn twice.

Four things can surprise people:

- **A waiting message with a file of a Project** is not sent. It keeps its text and says
  why, already while it waits. After the person edits it, it goes out. In the API, its `error` is
  `project_file_gone`. An edit of a script that still names the file is kept, but the message waits for
  one more edit or a retry.
- **A draft with a file of a Project** keeps only the path of the file, as text.
- **A Skill that a person could use only through a Project** is no longer offered to them, also not in
  a chat that loaded it before. That chat still answers. To give the Skill back, share it directly.
- **A key of `core.ai.chat.create` that was used with a Project** does not find its chat again. The
  call fails with `IDEMPOTENCY_CONFLICT`. Use a new key.

## The draft belongs to a chat and a person

**Breaking:** The text in the input belongs to a chat and to the person who writes it. Before, a
chat had one text that everybody who read the chat got, also a program. Now only the person gets
it, with a browser session or in the Cloud app on their phone. A program brings its own text with
each message and never touches the text of the person.

### Change your apps and scripts

| Removed or changed | Use instead |
| --- | --- |
| `draft` of `AiConversation`, in every answer and export | `GET /api/ai/conversations/:id/draft`, for a person who acts themselves. When you open a chat over the API or its stream, or create or copy one, the answer still has a `draft` for clients from before the update. A person who acts themselves gets their own one. Everybody else gets an empty one with revision `0`, for every chat. Do not read it. A page that sends the header `x-cloud-ai-draft: separate`, as `createAiChatController()` does, gets no `draft` there. |
| `GET /api/ai/conversations/:id/submission/:draftRevision` and `aiConversations.getDraftSubmission` | `GET /api/ai/conversations/:id/sends/:key` with the key of the message |
| `POST /api/ai/conversations/:id/turns` with `draftRevision` alone or with `queueId` | Always send a `key`. A program sends `content` instead of `draftRevision`. A client in which the person signs in, such as `cld`, sends `queue: true` instead of `queueId`. The answer in the queue is `{ queued: true, id }`; the server chooses `id`. |
| `queueId` from a program with an API key | Nothing: such a program cannot join the queue any more. With `queue: true` it gets `409` with the code `queue_person_only`. Send without `queue`. If the chat is busy, the answer is `409` with one of the codes `turn_running`, `queue_waiting`, and `queue_held`. Send the same message with the same `key` again later. Messages of such programs that already wait during the update are still sent. |
| `PUT /api/ai/conversations/:id/draft` from a program | Remove the call and send `content`. It answers `409` with the code `client_outdated`. |
| `POST /api/ai/conversations/:id/dictations/:dictationId/apply` from a program | Make the text with [`runAiTranscription()`](#a-recording-belongs-to-the-person-who-spoke) and send it with `content` |
| `draft` in `POST /api/ai/conversations` from a program | Create the chat, then send its first message with `content` |
| `AiSubmitConversationDraftInputSchema` from `@k2b/cloud/ai` | `AiSendMessageInputSchema` |
| `aiConversations.saveDraft` | Nothing: a trusted service has no draft. The person's page uses the route. |
| `draft` in the input of `aiConversations.createConversation` | `{ authority, content }` with the authority of the person who creates the chat |
| `draft` in the input of `aiConversations.createPlaceConversation` | Leave it out |
| `expectedDraftRevision` in the input of `submitChatTurn`, `prepareAiChatTurn`, `submitAiChatTurn`, and `enqueueChatMessage` | `draft: { authority, revision }` for a send from the input, and `sendKey` |
| `meta.submittedDraftRevision` of a message | `meta.sendKey` |
| `conversation()?.draft` of `createAiChatController()` | `draft()`, `draftOf(id)`, and `loadDraft(id)` |
| `uncertainSubmissions()` of the controller has the version of the draft | It has the key of the message |

A page that is open during the update goes on working, on the computer and in the app on the
phone. It saves its text with the version that it read, and it sends without a key. The server
then finds a repeated message by the version of the draft. Such a page does not hear when the
text changes on another device. If that happens, its next save is refused, and the text of the
other device stays. On the computer, the page shows both texts. The app on the phone shows its
message as failed; it can send the message after the person opens the chat again.

### Update the command line

The commands of the Assistant for `cld` change with Cloud. Older ones cannot send a message any
more. They tell the person what to do: run `cld plugins update assistant`, then send the message
again. An older `cld` uploads its attachments into the chat before its message is refused. These
files stay in the chat.

### What is stored

Core creates two tables when it starts. Both end with the chat, and a draft also ends with its
person. Only Core uses them, so an application with a database role of its own needs no right.

| Table | Content |
| --- | --- |
| `ai.message_drafts` | One row for each chat and person: content, version, and time |
| `ai.message_sends` | The key of each message that somebody sent, and the turn or the queued message that it became |

The step `message drafts` of [the conversion](#the-conversion-of-old-data) reads
`draft_content`, `draft_revision`, and `draft_updated_at` of `ai.conversations` and writes one
draft for each stored text, with its version and its time. It also takes an empty text that has a
version, and chats in the archive. The text in a chat whose person is gone goes away with the
chat, and the step only counts it:

```text
✓ agents: message drafts, drafts 214, of them empty 180, without a person, not converted 1, unreadable, now empty 0
```

The log contains numbers and no text. If the conversion stops in the middle, no draft is stored,
all old data stays as it was, and the next start does all of it again.

The step `chats` then checks that every text has its draft, and drops the three old columns. A text
that Core could not read, because an old error stored it in a wrong form, is lost with them. The
number after `unreadable, now empty` counts these texts.

If you [go back to the release before](/en/docs/operations/deployment-upgrades#go-back), people see
the texts from the time of the backup. Everything that they wrote since then is lost, drafts too.

## The files of a draft belong to the draft

**Breaking:** A file that a person attaches to the text in the input belongs to their draft until
they send the message. Before, the page put it into the chat at once. Then everybody who read the
chat saw it, and the agent found it, even when the person removed it or never sent it.

| Changed | What to do |
| --- | --- |
| `AiDraftContentPart` has the part `{ type: "upload", id, name, mediaType, size }`, also as the type `AiDraftUpload` | Handle it where you read the content of a draft. It has no `path`. The part `file` still names a file that is in the chat. |
| `AiComposerAttachment` has the kind `upload` | Handle it where you go through the attachments of a composer |
| `createAiChatController()` uploads the files of a message to `PUT /api/ai/conversations/:id/draft/files/:fileId` | Nothing. A server that you replace in a test needs this address. |
| `launchAssistant()` puts its files into the draft of the person | Nothing. The files are in the chat after the person has sent. |
| `draftSaveFailure()` can answer `files_missing` | Show `error()`, which names the files |

`POST /api/ai/conversations/:id/files` still puts a file into the chat at once. Use it in
programs, as `cld` does. A page that is open during the update uploads there until its reload,
and goes on working. It does not know the files of a draft. When another device adds one, this
page shows only the text, and its next save or message is refused, as after a newer text of
another device. The draft and the file stay as they are. After a reload, the page shows both.

A request that reads a chat or its queue without the header `x-cloud-ai-draft: separate` counts
as such a page. In the queue, it gets a file of a waiting message as a part `file`, whose `path`
is not in the chat yet. If you read the queue yourself and need the part `upload`, send the
header.

A removed file stays for 7 days, or for a shorter time if the chat needs the room. A phone that
was offline for longer then reads that the file is no longer there.

Core creates the table `ai.message_draft_files` when it starts. A row ends with the chat and with
the person. If the Assistant has a database role of its own, this role needs
[one more right](/en/docs/operations/deployment-upgrades#grant-access-to-separate-database-roles).
Drafts that already name files keep them, and these files stay in the chat.

## A recording belongs to the person who spoke

**Breaking:** A recording in a chat, its sound, and its text belong to the chat and to the person
who spoke. Before, the sound was a file of the chat. Then everybody who read the chat could listen
to it, the agent found it, and a copy of the chat had it too.

| Removed or changed | Use instead |
| --- | --- |
| `sourcePath` of a dictation, in the answers of `/api/ai/conversations/:id/dictations` | `GET /api/ai/conversations/:id/recordings` for the list, `GET /recordings/:recordingId/content` for one sound, and `DELETE /recordings/:recordingId` to delete it |
| The sound of a new recording among the files of a chat | The same routes, or `readRecordings()` from `@k2b/cloud/ai/server` for a page |
| `/api/ai/conversations/:id/dictations` from a program | Nothing: these routes answer `403`. The code is `draft_only_in_person`, unless an earlier check refuses a write with a code of its own. Make a text from audio with `runAiTranscription()` in your own service. |
| `conversation-dictations` in `AI_INVALIDATION_DOMAINS` and `AiInvalidationDomainSchema` | `AiRecordingsChangedSchema` on the channel `draft` of `/api/ai/live`. The channel carries two kinds of data now. Check it with both schemas and look at `type`. |

An open recording blocks only the input of the person who spoke. Somebody else in the same chat can
record at the same time.

A page that is open during the update goes on working. It does not hear about a recording on the
live channel it knows, so Core holds back its answer to `GET /dictations` until the text is there,
for a minute at most. If the page had already read before the update that a recording waits for its
text, it does not ask again. It shows the text only after a reload, and the text is not lost. This
page also does not show a new recording in the files of the chat until its reload.

Core adds the column `keeps_sound` to `ai.dictations` when it starts. Nothing is converted:
recordings from before the update stay files of the chat, and the person still finds them under
**Voice recordings**. A recording that is open during the update can still be inserted.

## Say who asks for a chat

**Breaking:** Functions of `@k2b/cloud/ai` that take a chat ask the
[rule for chats](/en/docs/ai/chat-runtime-and-streaming#who-may-use-a-chat) themselves. Your
application says who asks, and no longer who owns the chat.

| Removed or changed | Use instead |
| --- | --- |
| `ownerUserId` and `owner` in the input of `aiConversations`, `listAiOpenQuestions`, `statAiConversationFile`, `readAiConversationFile`, `writeAiConversationFile`, `createAiConversationArtifact`, and `createAiConversationView` | `asker` with the authority of the request, or `asker: { storedPersonId }` for work without a request |
| `aiConversations.getConversation`, `getConversationByShortId`, and the functions that change one chat, without an owner | They need an `asker`. `getConversationUnchecked` returns a chat that your own work already holds. |
| `countAiOpenQuestions(userId)` | `countAiOpenQuestions(asker)` |
| `authorizeCodeExecution(conversationId, turnId, userId)` | `authorizeCodeExecution(conversationId, turnId, asker)` |
| `findConversation(userId, conversation)` in the options of `createAiApprovalPreferenceRoutes` | `findConversation(asker, conversation)`. The first argument is now the `RequestAuthority` of the caller. |
| A comparison with `createdByUserId` to find out who may use a chat | `getConversation()` before you read, and `getConversationToUse()` before you write |
| A query of your own with `created_by_user_id` | `chatsOfAskerSql(asker, { atLeast, alias })` |
| `choice` or `form` in the input of `submitChatTurn` without a person | Pass `asker` too. Without it, the answer is refused. |
| `AiConversationOwner` and `AiConversationOwnerInput` | `AiChatAsker` and `AiChatAskerInput` |
| `createdByUserId` and `createdByServiceAccountId` of `AiConversation` | Nothing. A chat names its agent and not who started it. |
| `aiConversations.createConversation` and `createPlaceConversation` for a service account | Nothing. A service account has no chats, and both throw an `AiConversationCreationError`. |
| `createCompactionTurn`, `submitAiCompaction`, and `sendQueuedAiChatMessageNow` without somebody who asks | Pass `asker`. They throw `AiChatGone` when this person may not use the chat any more. |
| `aiConversations.archiveConversation` for every chat | It throws for the main chat of an agent, which cannot be archived. |
| `aiConversations.setMessageFeedback` without somebody who rates, and its answer with the rating or `null` | Pass `userId`. The answer is `{ ok: true, feedback }`, or `{ ok: false, reason }` with `forbidden` when the answer ran for somebody else and `not_found` when there is none. |
| `aiConversations.clearMessageFeedback` | `setMessageFeedback` with `feedback: null` |
| `watchAiConversation(conversationId, onUnwatched)` | `watchAiConversation(conversationId, personId, onUnwatched)`. Only the person whom an approval asks can hold its notice back with an open chat. |
| `abortAiTurn` without somebody who asks | Pass `asker`, or `asker: null` for work of your own that no request started |
| `conversationTitle` in the feedback of `aiUsage` and in `recentRuns` of `getEnrichmentOverview` | It can be `null`. The administration of AI gets no title and no error text from a private chat. |
| `message.origin` in the result of `core.ai.chat.read`, which was always there | It can be missing, so check it before you use it. It is missing when the message came from a chat that the reader may not read, or that no longer exists. |

Nobody can open more chats than before. Two rules hold for a person:

- A waiting message starts only while its person may use the chat. Otherwise it fails, and its
  text and files stay. The person sees that it was not sent and can send it again later. It never
  starts again by itself. The queue names the reason as `chat_unavailable` for a lost chat and as
  `sender_blocked` for a locked or expired account. A message that Code or another chat sent fails
  with `source_restricted` instead of `sender_blocked`. If a message from Code, another chat, or an
  alarm is refused, it does not start again, and its text and files are deleted.
- If somebody loses a chat in the moment in which they send, they get the answer for a chat that
  does not exist. The message, the draft, and its files stay as they were.

## Tables for agents

Core creates the tables of agents when it starts. Every person gets a personal agent
called Gustav. Every chat belongs to an agent, and the agent [keeps what it learns](#what-an-agent-learns).

| Table in the schema `ai` | What it holds |
| --- | --- |
| `agents` | An agent with its person, its one service account, its name, instructions and model |
| `agent_access` | Who has "Use" (`read`) or "Manage" (`admin`) at a shared agent |
| `agent_rules` | For an action or query that somebody has set: `auto`, `ask` or `never` |
| `agent_places` | A reminder of where somebody added a shared agent. It gives no access |
| `agent_jobs` | A job: everything that belongs to one request to an agent, with its state and its one result |
| `agent_changeover` | One row that says when the conversion of old data ran |

The database refuses a state that an agent must never have, also when somebody writes
with plain SQL:

- a change of the kind, the person or the account of an agent
- a second default agent of one person, or a shared agent as the default
- a person who has agents and no default agent. So nobody can delete the default agent
  before another agent is the default, and the last agent goes only with the person
- a grant or a place at a personal agent
- the level "Edit" (`write`) at any agent, also when a grant that exists is changed
- a grant at a shared agent for somebody who [cannot get it](#shared-agents)
- a shared agent that loses its last person or group with "Manage"
- an account that was not made for exactly this agent

What happens to the account of an agent depends on the kind of the agent:

| Event | Personal agent | Shared agent |
| --- | --- | --- |
| Somebody deletes the agent | The database disables the account and revokes its mandate in the same transaction. The account stays, because comments, drafts and histories refer to it | The database deletes the account with its mandate, and Core removes everything that was shared with it in any app |
| The person is removed | Their agents and all accounts of those agents go too, also the disabled ones | The agent continues |

The database also protects the account of a personal agent when somebody writes with
plain SQL:

- Nobody can delete the account while its person exists.
- Nobody can enable the account of a deleted agent.
- Nobody can give it access to an object, put it into a group or make it the manager of
  a group.
- It gets no API key.
- No other agent gets the ID of a deleted personal agent.

Every agent has one [mandate](/en/docs/identity/background-mandates#the-mandate-of-an-agent). The
database writes it with the agent and refuses everybody else who writes it. When Core starts, it
first revokes every other confirmed mandate with the owner `core` and the type `agent`, and every
other mandate that the account of an agent has. Each one gets a `mandate.revoke` entry in the audit log.
Then Core adds the mandate to every agent that has none, in one statement. The agents of somebody
who is locked or has expired get a paused one. A later start finds nothing to do. If an agent still
has no mandate, Core starts anyway and writes the number of such agents to its log. To add the
mandates took half a second for 1,000 agents and two seconds for 5,000.

For this, the first start with this release replaces a constraint and adds two triggers
on `auth.mandates`. Nobody can read or write the mandates for that moment. Core waits two seconds
for each lock, then lets everybody else go first and tries again. Later starts take no lock there.

The table of chats, `ai.conversations`, gets three columns:

| Column | What it holds |
| --- | --- |
| `agent_id` | The agent of the chat. Every chat has one and ends with it |
| `private_to` | The person of a private chat with a shared agent. The chat ends with the person |
| `is_main` | Whether it is the main chat. An agent has one, and with private chats one for each person |

A chat that has an agent keeps it. The database refuses another agent or none, and another id
for this chat.

Core adds the columns without reading the table. It builds their indexes when it converts
the chats, while nobody can write in them. In a new installation, it builds them at the
first start.

For a job, the database refuses:

- a change of its agent, chat, source, key, content hash, giver or sign-in limit
- a change of state that is not in the table below, and every change after the end
- an end without a result or a reason, and a second result
- deleting it while its chat and its agent exist
- a chat that belongs to another agent or to none

| From | To |
| --- | --- |
| `queued` | `running`, `failed`, `stopped` |
| `running` | `queued`, `waiting`, `done`, `failed`, `stopped` |
| `waiting` | `queued`, `failed`, `stopped` |

The database sets the time of the end. A job ends with its chat or its agent. It stays when
the person or the service account that gave it is deleted, and keeps only their id.

`ai.queued_messages` and `ai.turns` get the column `job_id`. It is empty in every message and
turn until a later release, and it can only name a job of the same chat. Core adds both
columns without reading the tables, and builds no index for them yet.

Only Core writes to these tables. The Assistant reads four columns of `ai.agents` and two of
`ai.agent_access` when somebody opens its page or a chat. If it has a database role of its own,
[grant it these rights](/en/docs/operations/deployment-upgrades#grant-access-to-separate-database-roles).
No other application needs rights on these tables.

### Shared agents

A shared agent belongs to nobody. It goes on when the person who created it leaves. There are
two kinds: a **team** agent, and an agent with **private chats**. Core has the functions that
create, share, rename and delete them, and the routes and the dialog that share them. No page uses
them yet.

These accounts and groups can get access to a shared agent:

| Who | "Use" | "Manage" |
| --- | --- | --- |
| Person, group | Yes | Yes |
| All signed-in people | Yes | No |
| Service account with rights of its own, at a team agent | Yes | No |
| Service account at an agent with private chats | No | No |
| Everyone without signing in | No | No |

Only a person manages an agent, and only in the browser or in the mobile app. An API key, a
program, a background mandate or the personal agent of this person gets "Use" where the person has
"Manage". The same holds for a service account in a group that has "Manage". At an agent with
private chats, a service account gets nothing through a group.

Somebody who manages the agent reads and changes its access over these routes of Core:

| Route | What it does |
| --- | --- |
| `GET /api/ai/agents/{id}/access` | Lists the entries with names, and a `revision` of the whole list |
| `POST /api/ai/agents/{id}/access` | Gives `principal` the `permission` `read` ("Use") or `admin` ("Manage") |
| `PATCH /api/ai/agents/{id}/access/{accessId}` | Changes the `permission` of an entry |
| `DELETE /api/ai/agents/{id}/access/{accessId}` | Removes an entry |

Each change answers with the new `revision`. Send the last one as `expectedRevision` in the body, or
in the query of `DELETE`. Then Core answers `409` and changes nothing if somebody else changed the
access meanwhile. `409` with `retryable: true` means that somebody is changing access at this
moment, so send the same request again. Somebody with "Use", and a key or a program of a manager,
get `403`. Everybody else gets `404`, as for an agent that does not exist. So does everybody for a
personal agent, which has no entries.

On a page built with `@k2b/ui/v2`, `openAgentAccess({ id, name, privateChats }, { locale })` from
`@k2b/cloud/access/agent` opens the access dialog with these routes. It resolves `true` when a
change was stored.

Other applications read an agent as the type `core.agent`. The reader `core.agent.read` returns the
name, a description, the kind (`personal`, `team` or `private_chats`), and in `view.permission`
what the caller may do: `read` for "Use" and `admin` for "Manage". It never returns the
instructions, the model, the rules, the places, the people or the account. Everybody who may not
use the agent gets `NOT_FOUND`. The type has no action.

At least one person or group keeps "Manage". The database refuses every change that takes the
last one away, whoever writes, also when two transactions change the access at the same moment.
It checks this when the transaction ends, so one transaction can replace all managers. An agent
can still lose its last manager, because Cloud never refuses to remove a person or a group for
the sake of an agent. An administrator then [gives somebody
"Manage"](/en/docs/operations/cli-administration#give-an-agent-a-manager-again).

When the agent gets another name, its account gets it too. After the agent is deleted, the
audit log keeps the name of the account. The activity lists of Spaces, Notebooks and Mail show
"Former service account", as for every deleted service account. The ID of a deleted agent is
never used again.

Core adds triggers on `auth.access`, the table of all grants in Cloud, and on
`auth.service_accounts`. The first start with this release takes the lock `SHARE ROW EXCLUSIVE`
on the first table three times and on the second one once, each time only for the moment that it
needs to create one trigger. Reading goes on meanwhile, and writing waits for this moment. Later
starts take no lock there. A grant that has nothing to do with an agent is written as before.

### When a person gets their agent

A person who opens the Assistant and has no agent gets one from Core. This also applies to
the Assistant in the Cloud app on a phone, and to the panel that shows the Assistant in other
applications. If Core refuses or does not answer
within two seconds, the page opens without an agent and the next opening tries again. The log
of the Assistant then has one line: "The Assistant could not find or create the agent of a
person, or let it go on." The error in this line says why. `permission denied for table agents` means that the
database role of the Assistant lacks the right to read `ai.agents`.

After a lock or an expired account, the agents of a person are stopped. They go on in the same way:
when the person opens the Assistant.

### The conversion of old data

As the last step of its start, Core converts old data to agents. The conversion runs once,
in one transaction. If a step fails, all data stays as it was, Core does not start, and the
log names the step.

| Step | What it does |
| --- | --- |
| `default agents` | Gives a default agent called Gustav to every person who has no agent and has old data |
| `message drafts` | Makes the text in the input of each chat the draft of the person to whom the chat belongs. See [The draft belongs to a chat and a person](#the-draft-belongs-to-a-chat-and-a-person) |
| `memories` | Gives every memory with its earlier versions, every learning run and every observation without an agent to the default agent of its person |
| `chats` | Makes every chat a thread of the default agent of its person. See [Chats belong to an agent](#chats-belong-to-an-agent) |

Old data is a chat, also an archived one, a wake-up, something that Gustav has learned, a
learning run, or Code that the person owns. People who are locked or have expired get an
agent too, because their data stays. A chat without a person gets none.

The log of Core then has the line `✓ agents: default agents, created <number>`. To list the
people with an agent and their accounts:

```sql
SELECT person.uid, agent.name, agent.is_default, account.status
FROM ai.agents agent
JOIN auth.users person ON person.id = agent.owner_user_id
JOIN auth.service_accounts account ON account.id = agent.account_id
ORDER BY person.uid, agent.name;
```

### Chats belong to an agent

**Breaking:** A chat names its agent and no longer the person who started it. Core makes every chat a
thread of the default agent of its person. It writes only the agent, so the title, the messages, the
files, the place, every time and the archive stay as they are. The main chat of each agent is new and
empty. [Chats become threads of Gustav](/en/docs/operations/deployment-upgrades#chats-become-threads-of-gustav)
tells an operator what to do before the update.

| What goes away | What to do |
| --- | --- |
| `created_by_user_id` of `ai.conversations` | In `@k2b/cloud/ai`, [say who asks](#say-who-asks-for-a-chat). A query of your own finds the person of a thread in `owner_user_id` of the agent: `ai.conversations.agent_id` refers to `ai.agents.id` |
| `created_by_service_account_id` of `ai.conversations`, and `owner_service_account_id` of `ai.conversation_creations` | Nothing: a service account has no chats any more |
| `draft_content`, `draft_revision`, and `draft_updated_at` of `ai.conversations` | See [The draft belongs to a chat and a person](#the-draft-belongs-to-a-chat-and-a-person) |
| The chats of a person or a service account that was removed | They are deleted with everything in them. The operator reads before the update how many there are |

The step stops, and everything stays as it was, if one of these is true:

- There is a chat of a service account.
- A text in the input has no draft.
- A chat would belong to another person than before, or would be missing.

The log names the number and no chat:

```text
✓ agents: chats, threads 2310, removed with their person 12
```

All files and recordings of a chat stand in the database. So they end in the same transaction as their
chat, and a conversion that fails has deleted none of them.

## What an agent learns

**Breaking:** What an agent learns belongs to the agent and the person. Before, it belonged to the person
alone. [Files, Skills, and personalization](/en/docs/ai/files-skills-and-personalization#to-which-agent-an-entry-belongs)
says for which agent a chat counts. Every person keeps all memories, and they stand at their Gustav.

### Change your code that uses memories

| Changed | What to do |
| --- | --- |
| `list`, `create`, `get`, `getByShortId`, `update`, `updateByShortId`, `delete`, `deleteByShortId`, `supersede`, `wasDeleted`, `selectHot` and `applyBackgroundProposal` of `aiMemories` in `@k2b/cloud/ai` | Pass `{ agentId, userId }` where you passed the id of the person. In Core, `ensureDefaultAgent({ userId })` returns the default agent of a person and creates it if it is missing |
| `aiMemories.listFromConversation(userId, conversationId)` | `aiMemories.listFromConversation(conversationId)`. The chat says whose memories these are |
| `start` and `list` of `aiMemoryLearningRuns` | Pass `agentId`, too |
| `AiMemory` has the new field `agentId` | Add it where you build such an entry yourself, for example in a test |
| `createCloudAiMemoryTool()` finds the agent and the person through the chat | Run the tool with `conversationId` in its context. Without it, the tool answers that the chat has no memories |
| `listCandidates` and `listWorkflowPatterns` in the `deps` of `learnAiMemoriesFromPrivateChats()` | Return `agentId` with each turn and each pattern. At a turn it is `null` while the person has no agent |
| `decide` in the same `deps` | Its type now names only `userId`, `conversationId` and `turnId` of the turn. Do not rely on anything else |
| `GET /api/ai/memories` | Each entry has `agent` with `id` and `name`. The list holds what the default agent knows |
| `GET /api/ai/memory-learning-runs`, `GET` and `PUT /api/ai/prefs` | The answer has `agent`, or `null` while the person has none |
| `GET /api/ai/prefs/system-prompt` | The prompt holds what the default agent knows, as a new chat gets it |
| `cld assistant personalization` | `list` has the column `agent`, and `status` and `configure` name the agent |

### How memories are stored

`ai.memories`, `ai.memory_learning_runs` and `ai.memory_workflow_evidence` get the column `agent_id`. A row
ends with its agent and with its person. From the first start of the new Core on, the database refuses a
new row without an agent, in every installation. The [conversion](#the-conversion-of-old-data) gives the
older rows their agent, so an installation without old data needs nothing else.

The same text can now stand at two agents of a person. So the unique index `uniq_ai_memories_agent_content_active` over
agent, person and text replaces `idx_ai_memories_user_content_active`.

Only Core uses the new table `ai.memory_learning_bookings`. It holds what each learning run cost a person, with the
time and without any content. The monthly budget counts these bookings and the recorded use of the decision
model, because a turn that it turns down has no learning run. A deleted chat or agent gives nothing back.
For the learning runs of the current month, Core adds the bookings when it starts.

If you start an older Core by mistake, it does not finish its start, because the conversion removed a
column that it needs. It changes no stored memory, and the next start of the new Core goes on as before.

## Code downloads come from the checker, not the route's name

The UI v2 Code page lists a route as a download only when the checker proved
that it answers with `c.file(…)`, and otherwise only with an error status
(`download: true` in the version's route manifest). It no longer guesses from a file name in the path,
so a JSON route such as `/data.json` stays a data route. Versions checked
before this release carry no such fact: their file routes show under **Forms
and API** without a download button until the Code's next version is checked.
The route itself keeps working. Nothing needs migrating. See
[Show Code as a project on UI v2](/en/docs/platform/code-page#show-code-as-a-project-on-ui-v2).

## Code page tabs: Versions and Secrets move into Files and Rights

The UI v2 Code page (`CodeProject`) shows the tabs Overview, Runs, Routes,
Files and Rights, and applications may add their own after them. The older
addresses stay valid: `?tab=versions` opens Files with the versions and
`?tab=secrets` opens Rights with the secrets, so saved links, notifications and
bookmarks keep working. `CodePageTab` keeps both values. The v1 `CodePage`
keeps its tabs and opens `?tab=routes` and `?tab=rights` as its overview and
secrets. On UI v2, **Review approval** and the note of a version that waits for
an administrator now open Rights, where the approval stands, instead of the
versions. Nothing needs migrating. See
[Show Code as a project on UI v2](/en/docs/platform/code-page#show-code-as-a-project-on-ui-v2).

## Code's RSQL connection becomes installation-wide

`core.code.rsql_url`, `core.code.rsql_api_token` and
`core.code.rsql_allowed_targets` move to `rsql.url`, `rsql.api_token` and
`rsql.allowed_targets`. Core migrates the stored connection automatically;
database contents, placement and Code limits stay unchanged. Application
authors use `connectRsql()` from `@k2b/cloud/services/rsql` rather than creating
an app-owned connection. See [the upgrade note](/en/docs/operations/runtime-configuration#shared-application-databases).

Studio entries below describe older releases. Studio apps, their APIs and app data
are now retired without transfer; follow [Studio retirement](/en/docs/operations/studio-retirement).

## Code pages check what they read

A Code route now delivers its answer only to a visitor who may read every
resource the route read: the target and refs of each succeeded Query and each
resource read through its type reader. Other visitors get **No access**
(`403 code_page_access_denied`). Before, every signed-in member saw what the
owner's account could read.

- A page that should show the owner's data to everyone who opens it declares
  `{ audience: "owner-data" }` on the route. The change needs a new version and
  its approval; the administrators see the option in the review.
- A public route that calls any app Query needs `audience: "owner-data"`. So
  does a public route that uses the Code's own database, because the database
  outlives versions and may hold app data copied earlier: existing public pages
  that read their database answer **No access** until a new version declares
  `{ public: true, audience: "owner-data" }`. Pulse keeps its data off public
  routes entirely (`code.publicRoutes: false`).
- A Query that failed counts like one that succeeded, because its error text
  can carry data.
- Pulse reads have a target form, recommended for Code:
  `pulse.base(id).sql.run(...)`, `.source.list`, `.alert.list`, `.alert.read`,
  `.savedQuery.list` and `.schema.read`. The app-wide forms with `baseId` keep
  working everywhere, also in Code; Cloud checks the base they name for each
  visitor like a target. They are planned for removal from Code in a later
  release, which this page will announce.
- `sql.run` and `base.sql.run` return a cursor for the next page; use `ORDER BY`
  so pages stay stable.

See [Who may see what a page read](/en/docs/platform/code-sdk#who-may-see-what-a-page-read).

## One chat-writing capability

`ai.chat.send` replaces `ai.chat.run`, `ai.chat.deliver` and the published
`ai.chat.message` (since `cloud-v0.10.0`). This is part of the breaking Code
release (#3010). Replace `{ prompt }` with `{ text, context? }`, refresh the
generated SDK, and read accepted-message state with
`ai.chat.read({ id: chatId, message: sent.id })` instead of `ai.chat.run.read`.
Every send may start Gustav; delivery without a model response is removed.
Review shows the destination and full text. See the
[send contract](/en/docs/platform/capabilities#write-to-a-gustav-chat) and
[operator cutover](/en/docs/operations/code-runtime#upgrade-chat-writing-to-send).

## Code SDK declarations are simpler

Resubmit Code sources after updating these preview SDK contracts:

- Mail text readers use `mail.message.content.read` for inline message text
  and `mail.attachment.text.read` for inline extracted Markdown. These replace
  `mail.message.read-content` and `mail.attachment.read-content`, respectively,
  without aliases. `mail.attachment.content.read` continues to return the
  original attachment as a `FileRef`.
- Put schedule timing and metadata in one object:
  `app.schedule({ cron: "0 8 * * 1", name: "weekly" }, handler)`.
  Omitted `timeZone` inherits the instance's `app.timezone` setting.
  Schedule handlers receive `{ runId, scheduledAt, input }`.
- Use `core.ai.chat(id).run(...)` and target methods without repeating the
  target type prefix. For example, `owner.member.list(...)` replaces
  `owner.mailbox.member.list(...)` for mailbox Code.
- Read `CodeError.code` and `status`; codes use lowercase snake_case and
  403 remains distinct from 404. Action keys share one principal/capability
  scope across runs for 24 hours, including chat delivery and turns.
- Use `Button` and `cld code submit`. `Action`, `cld code push`, and the
  unfinished `app.nav`, `app.webhook` and `app.fetch` members are removed.
- Use `c.user.id`, `username`, `groupIds`, `groupNames`, `kind` and `name`.
  `groups` and `provider` are removed. Every signed-in person can reach
  non-public routes of personal Code too. Check visitor access in each
  handler; public routes always receive `c.user === null`.

See the [Code SDK](/en/docs/platform/code-sdk) for explicit access checks
and the [runtime notes](/en/docs/operations/code-runtime#schedule-and-result-delivery-compatibility)
for the schedule and route behavior.

## A stopped chat keeps its queue waiting

After a person stops a response, the chat no longer starts queued messages
automatically. This includes messages from automations and other chats. Send now
starts only the selected entry; a new message from the person resumes the normal
queue. Archiving retires waiting entries and their attached files.

Follow [Roll out chat queue holds](/en/docs/operations/build-and-deploy#roll-out-chat-queue-holds)
when updating workers. Existing queue entries remain intact; a Stop made before
this upgrade does not retroactively hold a chat.

## AI providers use their OpenAI-compatible endpoints

Cloud now uses Nessi 1.1, which has one chat adapter for OpenAI-compatible
endpoints. Every provider type keeps its name, stored connection and context
window. An address stored for a native API reaches the same service's
OpenAI-compatible API: Anthropic and Ollama addresses get `/v1`, and a Gemini
address ending in `/v1beta` or `/v1beta/models` uses `/v1beta/openai`. Review
these differences:

- **Anthropic** runs through Anthropic's OpenAI SDK compatibility at
  `https://api.anthropic.com/v1`. It returns no thinking text, ignores the
  thinking level, and supports structured output only as a strict JSON schema.
  Anthropic describes this layer as meant for testing and comparison. Budget
  reservations no longer assume an output limit of 8,192 tokens.
- **Gemini** receives the thinking level as `reasoning_effort` instead of
  `thinkingConfig`; structured tasks send `none`. Thought signatures of tool
  calls are kept and sent back, as Gemini 3 requires.
- **Ollama** is reached under `/v1` of its stored address. A profile's
  `contextWindow` is no longer sent as `num_ctx`; set the context length in
  Ollama itself, for example with `OLLAMA_CONTEXT_LENGTH` or the model's
  Modelfile.
- `top_p` from the OpenAI-compatible API is passed on as `top_p` for every
  provider type.
- A response cut off at the output limit runs none of its tool calls. The
  malformed-call limit now counts responses in a row, and a message the person
  sends during the turn starts it again.
- Read-only capability Queries of one response run at the same time, at most
  four at once.

See [Models and providers](/en/docs/ai/models-and-providers#set-the-thinking-level)
and [Failed turns](/en/docs/ai/chat-runtime-and-streaming#failed-turns).

## Gustav release: major release operator note

Code replaces Studio, Mail rules, automatic replies and scheduled Assistant
routines. The upgrade is a one-way, coordinated cut; follow
[Upgrade to Code](/en/docs/operations/upgrade-to-code) step by step.
Studio, Mail rule and routine retirement ship together with Gustav's rebuild
from exported definitions.

- **Before the upgrade:** on the old release, run
  `cld mail automation export --all --json` and
  `cld assistant tasks export --all --json` with an explicit administrator
  profile, validate both files, and back up the database. Nothing in Studio
  moves into Code: back up Studio data and the external RSQL databases now
  (one app's database: `cld assistant code database-export <app> --out
  <file>`), or lose them.
- **Gone without replacement:** Studio apps with their revisions, sharing,
  storage, files and RSQL databases; out-of-office, office-hours and
  reference automatic replies.
- **Rebuilt as Code by Gustav, then reviewed and switched on:** Mail rules
  become mailbox Code; routines become personal Code. No old definition,
  grant or enabled flag becomes active Code by itself.
- **Unchanged:** Grids workflows and apps, the public workflow engine
  `@k2b/cloud/workflows`, health webhooks, ordinary Mail and chat code runs.
- **Upgrade order:** freeze, export, stop and drain the old release
  (reconcile accepted or unknown Mail sends there), stop every old Core,
  Assistant and Mail replica, upgrade all applications, the Code runner and
  the CLI plugins together, and start Mail before Assistant. Never run old
  and new versions side by side.
- **The upgrade stops** while old Mail commands or sends are unresolved, when
  a pending chat HTTP request cannot be read (keep `APP_SECRET`), or when the
  Studio RSQL cleanup cannot reach RSQL. Fix the cause and start again.
- **History stays readable:** retired Mail rule logs and runs, routine
  messages and the routine archive, and Studio execution evidence. Nothing
  old runs again; old images refuse the new schema.
- **Rollback:** switch replacement Code off first, then restore the
  pre-upgrade backups, including external RSQL backups.

[Removed in the Gustav release](/en/docs/reference/code-release-removals)
lists every removed route, command, capability, setting and export with its
replacement.

## Existing Assistant routines and approvals adopt capability targets

The previous routine migration is superseded by [Routines became Code](/en/docs/operations/routines-to-code). Pending interactive approvals still adopt capability targets; proposals whose authority cannot be preserved require a new request.

## Incoming Mail automations become mailbox Code

The earlier Mail target migration is superseded by Mail rule retirement.
Export the old definitions before upgrading; the old editor and executable
rules are removed. Gustav drafts mailbox Code from the export. Managers grant
its service account direct access to the intended destinations before activation.
Follow [Replace Mail rules with mailbox Code](/en/docs/operations/mail-automation-upgrade).

## Core Code Actions name the Code resource

For `code.run`, `code.secret.set`, `code.secret.delete`, `code.version.submit`,
`code.version.approve`, `code.version.reject`, `code.pause` and `code.resume`, move `input.codeId` to
`target: { type: "core.code", id: codeId }`. Chat and MCP use the flat field
`code`. Version binding results and exported domain service schemas still
contain `codeId`; omit it from capability decision input. Installation-wide
`code.policy.update` keeps group selectors in its policy document.

## Network and AI environment values become administrator settings

This release imports nine network and AI values at startup, without replacing
stored rows. `GOTENBERG_URL` is bootstrap-only; `CLOUD_IDENTITY_JWKS_ORIGIN`
is replaced by `CLOUD_CORE_INTERNAL_ORIGIN`, and `GATEWAY_INSTANCE_ID` defaults
to a random per-process ID. Run `cld admin settings status --env` before
removing legacy variables. Follow the [operator migration steps](/en/docs/operations/deprecations-and-migrations).

## Apps ship their own Assistant Skills

Built-in Skills such as `cloud-grids`, `cloud-mail`, and `skill-creator` no
longer come from templates inside Core. Each app now ships its Skills as
Markdown files and declares them with `defineApp({ skills })`; third-party apps
can do the same. See [Ship Assistant Skills](/en/docs/platform/assistant-skills).

Skill templates are removed: `seedCloudAiSkills`, `aiSkills.seedOnce`,
`aiSkills.admin.applyTemplate`, the `AiSkillTemplate` type, the
`templateId`, `templateVersion`, `currentTemplateVersion`, and `templateStatus`
fields, `GET /api/ai/skills/templates/:name`,
`GET /api/admin/core/ai-skills/templates`,
`POST /api/admin/core/ai-skills/:skillId/template`, and
`cld admin ai skills templates` and `associate`. Use the new `source` field and
the reset, restore, and adopt actions instead. The `cld admin ai skills reset`
command no longer takes a template; it resets to the app version you name with
`--app-version`, shown by `cld admin ai skills list`.

On upgrade, Core links every installed built-in Skill to its app. Skill IDs,
access, personal **Enabled** settings, and administrator changes stay; a deleted
built-in Skill stays deleted. `skill-creator` now belongs to Assistant. An
unchanged Skill updates when its app starts; a changed one shows
**App update available**. A copy that was never linked to a template shows as
**Name in use** until an administrator selects **Use existing Skill**. App
Skills are now offered only to people who may open the app, by the same rule as
app access: guests no longer see the Skills of apps closed to them, such as Weather,
and only administrators see those of an app reached only through the admin
area. Until an app runs the new release, its Skills are not offered. The
upgrade is one-way for Core: after the new Core has started, never start an
older one against the database; restore the database backup to go back. See
[Assistant Skills after the upgrade](/en/docs/operations/build-and-deploy#assistant-skills-after-the-upgrade).

## Assistant notices when an offer fits

At the start of a followed turn, Cloud now checks the message and the latest
messages of the chat for three offer cases: a second format correction in a
row, a tone correction of a mail draft, and a reference to earlier work such
as "like last week". When one fits, the turn gets one short instruction to
offer a Skill or to remember the preference once at the end, so models that
skip the general Suggestions rules still make the offer. The tone case no
longer requires a Skill to have shaped the result. A question such as "What
can you do for me?" adds a bounded summary of the user's other chats and of
the Cloud items used in them; it holds only Assistant data, not which apps
have data for the user. Suggestion limits, organization instructions, and a
user's request for no suggestions still take precedence, and the instruction
repeats them. No setting changes; scheduled task runs are unaffected. See
[Turn recurring work into a Skill](/en/docs/ai/files-skills-and-personalization#turn-recurring-work-into-a-skill).

## AI provider behavior with Nessi 0.17

Review AI model output limits and budgets when upgrading:

- Anthropic defaults to 8,192 output tokens, including thinking, unless the
  profile or call sets an explicit limit. Budget reservations use that default.
- Gemini output usage includes thinking tokens, so reported reference costs
  and budget consumption can exceed visible-answer token counts.
- Failed and aborted turns retain already-reported usage. Each provider request
  is charged once, and its loop aggregate includes that usage for display.
- Provider-stopped answers, including refusals and content filters, end as
  failed turns. Their tool calls never run or resume, and the chat offers
  **Continue**.
- Structured tasks and compaction keep their previous reasoning requests; only
  OpenRouter now receives that `low` level in its `reasoning` object instead of
  a top-level `reasoning_effort`.
- An Ollama profile with `contextWindow` now sends it as `num_ctx`, so Ollama
  allocates that window instead of its memory-dependent default. Check that the
  server has memory for it, or clear the field.

See [Models and providers](/en/docs/ai/models-and-providers#set-the-thinking-level),
[Failed turns](/en/docs/ai/chat-runtime-and-streaming#failed-turns), and
[Usage and feedback](/en/docs/ai/usage-and-feedback#read-the-report).

## Assistant keeps calculate loaded and offers after corrections

`calculate` is no longer a deferred built-in: a turn that offers it can call
it without `load_tools`, and only then does the platform prompt add a rule that
requires it for every amount, sum, or other number the model derives itself.
Numbers that a tool, file, or code result returns are stated as returned. A
fixed conversation tool scope that excludes `calculate`, or a model without
tool support, gets neither. The prompt also shows dates and times in the
runtime time zone, sends references to earlier work outside the current chat
to `core.ai.chats.search`, and lists the Skill and preference offer cases
under Suggestions instead of the Skill catalog.

The built-in `cloud-assistant` Skill template moves to version 3 with a
description that names such references, and `assistant-code-mode` moves to
version 62 with a description that points plain arithmetic to `calculate`. An
unmodified copy that is already linked to its template updates at the next
start; a customized one shows **Update available** under **Admin > AI >
Skills**. An older copy without a template link stays unchanged until an
administrator selects **Link to template**, as described in
[Update and override app Skills](/en/docs/ai/files-skills-and-personalization#update-and-override-app-skills).
No setting changes. See
[Turn recurring work into a Skill](/en/docs/ai/files-skills-and-personalization#turn-recurring-work-into-a-skill).

## Assistant may end a reply with one offer

The platform prompt now tells the model what the chat keeps visible and allows
one concrete offer at the end of a reply, such as drafting an answer or saving
recurring work as a Skill. It replaces the earlier rule against repeated offers.
Scheduled task runs do not get these sections. Organization instructions that
ask for no suggestions, or for a different closing, take precedence; review
existing organization instructions that mention offers or follow-up questions.
The model also keeps intermediate files below the chat folder `/temp/`. See
[Files, Skills, and personalization](/en/docs/ai/files-skills-and-personalization#what-the-model-knows-about-the-chat).

## Failed Assistant turns say why and how to go on

A failed Assistant turn now stays visible in the chat with a notice that says
why it failed and what comes next, and offers **Continue** when a new turn can
finish the work. The server records the reason as a stable code in
`meta.turnError` on the turn's last message; see
[Failed turns](/en/docs/ai/chat-runtime-and-streaming#failed-turns).

`AiTurn.error`, `AiConversation.runError`, and the `error` of `turn_finished`
no longer carry the provider's own message or other internal text, but the
worded reason, for example "The model service did not answer. The results so
far are kept. Send a new message to continue." Code that matched those texts
reads `meta.turnError.code` instead. Operators find the raw cause in the error
log entry `AI turn failed` under `ai:executor`. A failed turn no longer streams
a temporary "⚠️" text block. The chat controller's `error()` no longer repeats
a failure the turn's notice shows. `AiConversation.runTurnId` names the latest
turn, which `runStatus` and `runError` describe.

Applications that host the chat timeline add
`AiChatActions.onContinueTurn(message)` and send `message` through their
normal send path to offer **Continue**. See [Failed turns](/en/docs/ai/chat-interface#failed-turns).

Turns that failed before the upgrade keep "Worked 4 min · interrupted" and
show no notice. A chat whose earlier turn left a call without a result, such
as a stop while an approval waited, no longer fails its next turn at providers
that reject such a history. No setting changes. Update Core first, then
Assistant
([Roll out a release](/en/docs/operations/build-and-deploy#roll-out-a-release)).
Assistant shows **Continue** once both run this release.

## Assistant offers Skills for recurring work

In chats a person follows, Assistant now recognizes recurring work and may
offer once to save the approach as a personal Skill; the Skill draft keeps
procedure and format and leaves out chat content, names, amounts, and resource
IDs other than a Studio App the Skill calls. The offer appears only while
`skill-creator` is enabled for the user. The built-in `skill-creator` template
moves to version 3. An unmodified installation updates at the next start. A
customized copy keeps its content and shows **Update available** under
**Admin > AI > Skills** until an administrator resets it. No setting changes.
Scheduled chat routines are now retired. See
[Turn recurring work into a Skill](/en/docs/ai/files-skills-and-personalization#turn-recurring-work-into-a-skill).

## Assistant offers code tools in every turn and says why a tool is missing

Assistant turns with the default tool source offer server-run chat code tools
to browser, detached CLI and API clients. Scheduled chat routines are retired;
see [Routines became Code](/en/docs/operations/routines-to-code). `code_secret`
and local client tools require a client that declares and handles them.

The `load_tools` result changed. `loaded` and `alreadyLoaded` hold
`{name, call}` objects instead of names, and `missing` is replaced by
`unavailable`, a list of `{name, reason}` with the reasons `unknown`,
`not_offered_in_turn`, `not_allowed`, and `app_offline`. Code that reads
`load_tools` tool blocks from the conversation API reads the new fields; the
chat still shows results stored in the old shape. `load_tools` also accepts the
provider name of an app operation, and a call to a loaded app operation by its
capability ID now runs instead of failing as an unknown tool. See
[Tools and approvals](/en/docs/ai/tools-and-approvals).

No setting changes.

## Assistant turns end loops and long runs with an answer

A chat turn, including scheduled and background ones, now stops using tools
and answers in three cases where it used to go on until it failed:

- In the last tenth of the run time limit (`ai.turn_timeout_minutes`, default
  30), so with the default after 27 minutes. A turn that used to fail with
  "Run time limit reached" now usually completes with what it has done and
  what is still open.
- When the same tool call fails twice with the same input, or after six tool
  searches in a row without a completed step, the model first gets a hint;
  when either pattern appears again, the turn answers without tools. A
  steering message gives the turn its tools back.

No setting changes. Operators who want turns to keep their full run time for
tools raise `ai.turn_timeout_minutes`. See
[Loops within a turn](/en/docs/ai/chat-runtime-and-streaming#loops-within-a-turn).

## Code tool failures are tool errors, and App action inputs are objects

Assistant's server-run code tools now report a call that does not complete as a
tool error, and the chat shows that step as failed. The code host returns such a
call as `CodeToolFailure` (`{failed: true, error, guidance?}`, exported from
`@k2b/cloud/ai/browser`). The earlier `{error}` results and the `kind: "input"`,
`kind: "host"`, and `retryable` fields are gone. A run whose code fails still
returns its snapshot with `status: "error"`. `cld assistant code run` and
`cld assistant code action` fail as before when a started call does not
complete; the error they report is now the `CodeToolFailure` object.

`code_action` takes its `input` as a JSON object and defaults to `{}`. JSON
text, numbers, arrays, and `null` are rejected, and a value that does not match
the action's schema returns `ACTION_INPUT_INVALID` naming each rejected field.
Publication rejects an action whose `inputSchema` does not have
`"type": "object"`; saved revisions keep compiling.

Studio Apps published earlier can still list an action with a scalar or array
`inputSchema`. That action can no longer be called: its author must change the
schema to an object, read the value from that object in the handler, and
publish again. To list the current publications whose action input is not an
object schema, run:

```sql
SELECT artifact.short_id, artifact.published_title, action->>'name' AS action
FROM assistant.artifacts artifact
JOIN assistant.artifact_revisions revision
  ON revision.artifact_id = artifact.id AND revision.revision = artifact.published_revision
CROSS JOIN LATERAL jsonb_array_elements(revision.source->'files') AS file
CROSS JOIN LATERAL jsonb_array_elements((file->>'content')::jsonb->'actions') AS action
WHERE file->>'path' = 'app.actions.json'
  AND action->'inputSchema'->>'type' IS DISTINCT FROM 'object';
```

An action without a `type` in its input schema stays callable with an object,
but its App cannot be published again until the schema says `"type": "object"`.

Update Core and Assistant together. While their versions differ, and when a
turn resumes a call that an earlier release completed, a failed call can still
reach the agent as a successful result, as in earlier releases.

## Assistant turns fold finished work into one line

The chat shows each Assistant turn in four places: one work line, the delivered
results, the newest text, and receipts for actions and decisions. See
[Chat interface](/en/docs/ai/chat-interface#four-places-per-turn).

`AiChatActions.renderCodePresentation` now receives an accessor instead of a
value. Cloud calls it once per `code_present` call, as soon as the call starts,
so the host can reserve its frame and keep a running session when the turn
ends. Replace `renderCodePresentation: (result) => <View result={result} />`
with `renderCodePresentation: (result) => <View result={result()} />`, and
treat `undefined` as "still running".

The server records two facts it did not record before:

- A turn that ends without a loop end of its own, such as a stop while an
  approval waits or a turn the sweep finalizes, stores `aborted` after a stop,
  or `error` when it failed or its wait expired, as the loop end of its last
  assistant message. Turns that ended this way before the upgrade show as
  finished.
- The stored result of a call the user approved carries the decision, so the
  approval stays visible as a receipt; a call that never returned keeps the
  decision on the message that holds it. Approvals decided before the upgrade
  show as ordinary steps, except Cloud actions, which always get a receipt.
- The time a secret prompt in Studio waits for its answer now counts as
  waiting instead of work, as approvals and survey answers do.

The live turn snapshot carries `actionWaitMs` and `waitingSince`, so a client
that reconnects shows the same work time. Both fields are optional. Update Core
first, then Assistant
([Roll out a release](/en/docs/operations/build-and-deploy#roll-out-a-release));
open Assistant tabs show the new view after a reload.

## Conversation streams announce provider retries

The conversation stream now sends a `provider_retry` event while a model call
waits to be retried after a transient provider failure; see
[Transient provider failures](/en/docs/ai/chat-runtime-and-streaming#transient-provider-failures).
Only `turn_finished` ends a turn. A client must ignore event types it does not
know, as the chat controller of earlier `@k2b/cloud` releases already does.

The `assistant` CLI plugin of earlier releases reads any event it does not know
as the end of the turn. At the first retry, `cld assistant` and
`cld assistant turns watch` stop following the turn and exit with status 0,
while the turn keeps running on the server; `--json` and `--jsonl` report a
finished turn without status and with empty text. A profile keeps its plugin
version until you update it, and `cld update` replaces only the `cld` binary.
Update the plugin of each profile:

```sh
cld plugins update assistant   # the current profile
cld plugins update --all       # every profile
```

## Assistant learns from private chats by default

Learning personalization from private chats is now on for everyone who has not
chosen. Earlier releases kept it off until a person turned it on. A person's
own choice always wins: Cloud stores a choice only when they save the **Learn
personalization from private chats** switch in **Assistant settings >
Personalization** or run `cld assistant personalization configure --learning`,
and they can turn learning off at any time. Saving **Use personalization** alone
no longer records a learning choice. Learning needs AI and a usable background
model, reads only private chats, and stays within the monthly budget described
in
[Personalization](/en/docs/ai/files-skills-and-personalization#use-personalization-for-durable-user-context).

Learning now considers only private-chat turns that finish while it is on.
When Core first starts this release, it marks every earlier turn and workflow
receipt of people who had not turned learning on as already considered, so the
new default never processes chats from before the upgrade. Later, chats that
finish while a person has learning off are never learned from either, also not
after they turn it on.

Earlier releases stored "off" for every person who ran an Assistant turn, so a
stored "off" can be an explicit choice or just the old default. Cloud cannot
tell them apart and keeps all of them off. Only people without a stored choice,
in practice those who have not used Assistant yet, follow the new default. To
see how many people keep an "off" from an earlier release, run:

```sql
SELECT count(*) FROM ai.user_prefs WHERE memory_learning_enabled = FALSE AND memory_learning_chosen_at IS NULL;
```

### Switch earlier "off" values to the default

Learning is private-data processing, so tell people before it starts, for
example in your release announcement: it is on unless they turn it off, it
saves facts, preferences, and repeated workflows only from their own private
chats that finish from now on, and they can review or delete every entry under
**Saved personalization**. If you then decide that the "off" values from
earlier releases should follow the new default, run:

```sql
UPDATE ai.user_prefs SET memory_learning_enabled = NULL
WHERE memory_learning_enabled = FALSE
  AND memory_learning_chosen_at IS NULL
  AND NOT EXISTS (SELECT 1 FROM ai.memory_learning_runs run WHERE run.user_id = ai.user_prefs.user_id);
```

The statement never changes a choice saved since the upgrade, so you can run
it at any time. It also leaves out people for whom learning has already run at
least once: they had learning on, so their "off" is certainly their own choice.
Run history proves nothing about anyone else. An "off" from an earlier release
can still be deliberate, for example when someone turned learning on and off
again before it ever ran, and the statement switches those people on as well.
Learning then starts with chats that finish after the statement; their earlier
chats stay unprocessed.

There is no installation-wide setting for the default; learning stops only
while AI is disabled or no background model is available.

### Upgrade and roll back

Update Core and Assistant together and keep the mixed state short. A Core
replica of an earlier release shows learning as off for people without a
stored choice, although updated replicas already learn for them, and the chats
it finishes for people with learning off are not marked, so those chats can
still be learned from if learning is turned on for them later. An Assistant of
an earlier release saves both personalization switches together, so saving
**Use personalization** there also stores the learning switch as a choice.

Earlier releases treat a missing choice as off, but their settings dialog
sends the missing choice back, so saving only **Use personalization** fails for
those people. Before you roll back, store the earlier default for them and restore the
earlier column definition:

```sql
UPDATE ai.user_prefs SET memory_learning_enabled = FALSE WHERE memory_learning_enabled IS NULL;
ALTER TABLE ai.user_prefs
  ALTER COLUMN memory_learning_enabled SET DEFAULT FALSE,
  ALTER COLUMN memory_learning_enabled SET NOT NULL;
```

After a later upgrade, these people count as an "off" from an earlier release
again, and so does every "off" saved while the earlier release ran. Chats that
the earlier release finished can be learned from once learning is on for their
owner.

## Assistant live updates use the shared live layer

Core now serves AI live updates on the shared live layer, at the same path
`/api/ai/live`, with one channel, `user`. Database triggers on the AI tables
write them to the platform outbox in the transaction of each change; who
receives a change is decided when it is written. The visible
conversation streams over SSE in the browser too, from
`/api/ai/conversations/:id/stream`, as in the CLI. A returning tab replays the
updates it missed instead of reloading every Assistant view. See
[AI live updates](/en/docs/ai/chat-runtime-and-streaming#ai-live-updates).

The previous AI live protocol, its table, and its dispatcher are removed.
Code that used these exports stops type-checking:

| Removed | Use instead |
| --- | --- |
| `aiLiveRoutes`, `AiLiveRoutes`, and `AiLiveRoutesConfig` from `@k2b/cloud/ai/live` | Nothing: Core mounts the AI live socket |
| `latestAiInvalidationCursor(userId)` from `@k2b/cloud/ai/live` | `aiLive.cursor()` from `@k2b/cloud/ai/live` |
| `AI_LIVE_WS_TYPE`, `AiLiveClientMessage`, `AiLiveClientMessageSchema`, `AiLiveServerMessage`, `AiLiveServerMessageSchema`, `AiLiveCursorSchema`, `AiLiveRevocationCode`, `AiLiveErrorCode`, `AiTurnErrorCode`, `AiStreamEventSchema`, `aiTurnEventMessage`, and `parseAiLiveServerMessage` from `@k2b/cloud/ai/live-events` and `@k2b/cloud/ai` | `liveConnection()` from `@k2b/cloud/browser/live` speaks the socket protocol; parse the data with `AiInvalidationSchema` |
| `createAiLiveConnection`, `AiLiveConnection`, and `CreateAiLiveConnectionOptions` from `@k2b/cloud/ai/solid` | `createAiChatController()` with its default SSE stream, plus `liveConnection("/api/ai/live").subscribe("user", {}, …)` |
| `createPgOutbox()` options `onDelivered` and `maxAttempts`, and its unordered mode without `orderBy` and `sequence`, from `@k2b/cloud/services/outbox` | `orderBy` and `sequence` are required; a published row is deleted, and a failing row is retried until it is published |

`AI_INVALIDATION_DOMAINS`, `AiInvalidationSchema`, `createAiChatController()`,
`AiConversationStreamTransport`, `parseAiSse()`, and the conversation SSE
route stay. The data of an AI live update is the `AiInvalidation` it was
before.

### Update Core first

1. Replace every Core replica with this release, and make sure no Core replica
   of an earlier release starts again afterwards. Core's migration replaces
   `ai.enqueue_live_for_user()`; an earlier Core that starts again restores
   its own version, and its updates then reach no current Assistant tab.
2. Then update Assistant and Gateway Ops.

Assistant tabs that are open during the update lose their live socket once
and show "Live access changed or expired." until they are reloaded. Turns keep
running on the server; a frontend tool or approval that waits for such a tab
waits until it is reloaded. A tab of the new Assistant that reaches an earlier
Core reloads once and then shows that live updates stopped.

Gateway health reports an error on Core while `ai.enqueue_live_for_user()`
does not write to `events.outbox`: "AI live updates are not published: an
older Core restored ai.enqueue_live_for_user". Stop every older Core replica,
then restart one current Core replica; its migration restores the function.
Gateway Ops of this release also reports this error while Core's migration
has not run yet.

Proxies in front of Cloud must not buffer `text/event-stream` responses,
because browsers now stream conversations over SSE.

### Roll back

Roll back Core, Assistant, and Gateway Ops together, as the whole release.
Gateway Ops of this release would report the function that the earlier Core
restores as the error above and ask you to stop that Core. The earlier Core
restores its table and function when it starts. AI live updates that this
release wrote but had not published yet stay in `events.outbox`; they are
hints only, and you can delete them:

```sql
DELETE FROM events.outbox WHERE kind = 'live' AND app_id = 'core';
```

### Removed in a later release

Nothing writes `ai.live_invalidation_outbox` or the topic
`cloud-ai-invalidations` anymore. Until a later release removes both, an
earlier Core that still runs during the update finds an empty table instead of
an error, and the topic keeps its 128 MiB reservation; see
[Deployment requirements](/en/docs/operations/deployment-requirements).

## Encoded JSON metadata upgrade

For upgrades from the June 23, 2026 production baseline, the startup migrations
automatically repair encoded deleted-account, audit, and Venue objects. They discard
malformed Tools logs and Gateway registry snapshots, and cancel notification batches with
invalid selection containers. Valid data survives repeated startup. Stop old
writers before starting updated services; no manual repair command is required.
See [JSON metadata upgrade](/en/docs/operations/repair-jsonb-containers) for the
preservation rules and optional diagnosis. The NATS, identity, and OAuth release
prerequisites still apply independently.
Contacts can no longer be upgraded directly from that baseline; follow the
[Contacts short-ID upgrade path](/en/docs/reference/deprecations-and-migrations#contacts-requires-finished-short-ids).

## AI names

| Old | Current |
| --- | --- |
| `AiDataPolicy` | `AiDataBoundary` |
| `startAiRuntimeRecovery()` | `startAiRuntime()` |
| `aiConversationStore` | `aiConversations` |

The alpha AI service and runtime renames are hard cuts; there are no compatibility aliases.

## Remove compatibility code safely

1. search application source for the old symbol;
2. migrate and test each call site;
3. run the standalone package typecheck;
4. verify browser and server bundle boundaries;
5. remove local adapters that only supported the old shape.

The current package version does not assign removal dates to these APIs.

## AI model classes

The model-profile JSON setting and the five default/background/workflow/tool
model settings are removed. Configure providers, models, variants and class
assignments instead. See [Upgrading to model classes](/en/docs/operations/upgrading-to-model-classes).

Model pickers consume `AiPeopleModels["options"]`; the old `AiPublicModelProfile` type is removed. Server-side model listings use `AiModelProfile`.

Replace `requestedModelId` and `modelProfileId` request fields with
`model: { class: "balanced" }` or `model: { id: "variant-id" }`.
Structured results expose `model: AiResolvedModelRef`. Public history and
accounting fields use `modelId`; historical SQL columns keep their names.
Personal selection is `selection: AiModelRequest | null`. Old pricing/settings CLI
commands are replaced by `admin ai models update` and `admin ai variants update`.
