# How the Assistant works

Read this before you set up Projects, knowledge, references, Skills, memories,
or Code for someone. It explains what the Assistant can see, what it
may change, and in whose name. The [Assistant CLI](index.md) reference holds the
full command syntax.

In short:

- The Assistant always acts as the person who is chatting, with that person's
  current Cloud permissions. It never gets more access than they have.
- A Project reference is a pointer that the Assistant reads live, with the
  reader's own access. It grants nothing. Project knowledge and files are
  copies, and every Project member can read them. Linking a Skill
  to a Project is the one exception that grants access: members can use it.
- App reads never ask for approval. Changes to app data ask first, unless the
  app marks the Action as safe without approval.
- Scheduled chat routines are retired. Rebuild reviewed personal Code to start
  an ordinary owner-authorized turn with its normal approvals.
- Your own direct `cld` calls are not Assistant turns. They run with your CLI
  profile's identity and skip the Assistant's approval prompts, so ask the user
  before you change their data.

## What the Assistant is

The Assistant is each user's personal Cloud agent. Every chat belongs to one
user. Chats in a Project stay private to the person who started them. The agent
runs in Cloud, not on your machine; local file and shell access exists only in an
interactive `cld assistant` session in local tools mode `ask`, the default.
Use `--no-bash` or `/permissions off` to stop offering local tools.

It works with two kinds of tools:

- **Built-in tools:** chat files, document reading, web search and import, PDF
  creation, chat code, memories, Skills, and the current Project's
  knowledge and files.
- **App capabilities:** typed Queries (reads) and Actions (changes) that each
  installed app publishes. The Assistant finds and loads them while it works,
  so a new app is usable without any Assistant setup. List them with
  `cld capabilities catalog --json`.

## Find chats at places

A chat at an application resource stays private to its owner. The ordinary
chat list omits these chats. Use `cld assistant chats list --place any` to list
them, or `--place example.conversation:Marta1` for an exact place. The table
includes a `place` column; JSON includes `place.ref` and the stored `place.title`.
Starting over archives the current place chat; its replacement is created with
the next message. Unread and attention counts include place chats.

## Work in a local folder

Start `cld ai` in the folder you want to read or organize. The default `ask`
mode lists, reads, uploads, and creates ordinary files there without questions.
Appending, replacing, moving, Bash commands, protected paths, and other folders
ask first. Writing, downloading, or moving to `AGENTS.md` or anything under a
`.agents` folder also asks, even for a new file, because it becomes
instructions for the assistant; reading these files stays free. **Enter =
No**; only typed `y` or `yes` approves. Local approvals are never remembered.
`/permissions off` refuses every local tool, including pending calls from
resumed turns. Print mode sends no local context.

`local_list` finds files with case-insensitive globs and paginated results.
`local_read` returns numbered text pages; PDFs, images, office documents, and
spreadsheets are uploaded so Cloud tools can read them. `local_upload` copies
selected files into the chat, retaining local parent folders by default.
A local folder named `project` or `skills` lands below `/local/`, because
Cloud reserves those chat folders: `project/Rechnung.pdf` goes to
`/local/project/`.
Uploads remain there until the chat is deleted. `local_download` saves a chat
file, and `local_write` creates, appends, or replaces text. New files appear at
their chosen path only after the write finishes. A failed download leaves no
partial file at that path. Creating never replaces a file that appears
meanwhile. Creating requires a filesystem that supports hard links; if the
folder does not support them, choose another folder. Replacement reviews the
current size and modification time, then writes a temporary file before
replacing the old one. Appending checks for edits since review and uses the
filesystem's append mode so simultaneous appends do not overwrite each other.
Network filesystems may not provide that guarantee. `local_move` reviews the
whole batch, stays inside the start folder, and
reports conflicts and partial progress. No tool deletes local files; Bash can
delete them only after its command is approved. Every local tool except Bash
stops after 120 seconds of work; time spent on a question does not count.

For Bash, writes, downloads, and moves, cld saves an execution claim after
approval and a result before sending it to Cloud. The same call does not run
again after a restart or in two terminal or editor processes sharing your OS
account and state folder. A lost result is sent again. If cld stops after the
claim but before saving the result, it reports **Outcome unknown** and sends a
failed result. Check the files or command before repeating anything: it may
have run partly, fully, or still be running. Assistant can request a new call;
another computer, OS account, state folder, or an older cld is not covered.
Restart your editors after updating.

Claims and undelivered results live under
`$XDG_STATE_HOME/cloud/cld/local-calls/v1`, or
`~/.local/state/cloud/cld/local-calls/v1` when unset, across profiles. The folder
is private to your OS account (0700; files 0600). Results can contain command
output. cld removes entries after delivery or after Cloud confirms the call
has ended; age alone never removes them. Keep this folder when recovering a
chat. File tools refuse it and moves of its ancestors; approved Bash still
has your OS account's access. Resent Bash results can omit the previous session's
full output file and say when it is unavailable. If a claim cannot be saved,
the step fails before running and names its storage path. If only saving the
result fails, cld warns and still sends it from memory.
If the pending-call check fails before the effect starts, cld releases its
claim and leaves the step pending for a later connection. A crash while writing
state can leave an incomplete entry; cld keeps it until that call is checked
again. Cleanup never treats an inaccessible chat as proof that a call ended.

Paths are checked by real target, including symlinks; new files are checked by
their parent. Reads, uploads, attachments, and AGENTS.md send the file that was
checked, even if the path names another file after its question; a checked file
that was replaced in the meantime fails. cld's own configuration is refused under
any name, including a hard link. Files above Cloud's 50 MB chat file limit are
refused before cld reads them. Starting in home or above asks for every file access and refuses
moves. Protected paths include `.env`, `.env.*`, `*.pem`, `*.key`, `*.p12`,
`id_rsa*`, `id_ed25519*`, `.npmrc`, `.netrc`, `.git-credentials`, `.ssh/`,
`.gnupg/`, `.aws/`, and `.git/`. cld's own configuration is always refused.
Folder walks never descend into those four protected directories or follow
symlinked folders.

cld rereads AGENTS.md between the nearest Git root and the start folder on
every send. Without Git, only the start folder is used. The exact uppercase
filename matters. AGENTS.md files whose real targets leave the project root,
or whose given paths or targets are protected, are skipped and reported even
after trust. Instructions go root first, closest last; the 32 KiB budget favors
the closest files and marks shortened content. Project Skills are found
in `.agents/skills/<name>/SKILL.md` along that path; global Skills come from
`~/.agents/skills`. Closer project Skills win, then global, then Cloud.

Project instructions load only after a trust question. **Trust this folder**
stores the root realpath in the current profile's `assistant.trustedFolders`
default on this device. **Only this session** loads without saving; Enter keeps
project instructions and Skills out for the session. Global Skills never ask.
Trust does not approve commands or changes. Instructions can steer what the
assistant does with your Cloud data, so review them before trusting a folder.

`/skills` shows origins, hidden duplicates, and problems. `/<skill>` selects
one for your next message; `/<skill> <text>` sends it immediately. Up to four
local Skills can be selected; selections clear after sending. A Skill marked
`disable-model-invocation: true` starts only through its slash command.
Manual-only entries count toward the 64 local Skills sent to Cloud and hide
same-named Cloud Skills, but never appear in the model's catalog. SKILL.md files
larger than the public Skill limits allow are skipped before reading.
`load_local_skill` loads an invocable Skill's body and lists supporting paths.
Trusted Skill folders and cld's session folder are free read roots. The Skill
`cloud-cli` is hidden because cld reaches Cloud through its own tools.

Working plans print a checklist on stderr: `[x]` complete, `[>]` in progress,
`[ ]` pending; cancelled items are omitted. Bash output above 64 KiB combined
is saved in a private, lazily created temporary session folder. Its result
includes the first and last output segments and the full-output path; the
terminal still shows all captured output. The folder (0700) and output files
(0600) are removed when the session ends.

### What leaves your computer

| Content | Destination |
| --- | --- |
| Messages and `@` or `/attach` files | Your Cloud chat and the model when read |
| Tool arguments and results, including local text and Bash output | Your Cloud chat and the model |
| Uploaded files | Cloud chat storage, available to its tools and model |
| Trusted AGENTS.md, Skill names/descriptions, and loaded or selected Skill text | Cloud and the model |
| Workspace path, OS, shell | Cloud and the model on each interactive send |

The [CLI reference](index.md) describes each tool and its limits. Use
`cld assistant prefs system-prompt --local` to preview the local client prompt
with this profile's default tools mode.

## Whose permissions it uses

Every app capability call runs as the chat's owner. Cloud resolves that user
again for each turn and the owning app checks current access on every call.
Revoked access takes effect on the next call. Turns started from the Cloud
mobile app run without the administrator role.

A service account signed in with client credentials cannot chat with the
Assistant, because chats need a person. It can still create a Project and
becomes its `admin`. Grant the person `admin` with
`projects access grant "<project>" <user-id> --type user --permission admin`.
A Project always keeps at least one `admin`, so the service account can then
remove its own entry with `projects access revoke`.

For a shared Project this means:

| Situation | Result |
| --- | --- |
| A member can read the referenced note | The Assistant reads the current note in that member's chats |
| A member cannot read the referenced note | The read fails in that member's chats; nothing is exposed |
| A member has Project `read` access | They can read the Project's instructions, knowledge, and files, and the Assistant uses them in their chats |
| A Skill is linked to the Project | Members can read and use it while they belong to the Project |
| A member loses Project access | New turns in their Project chats fail until access returns |

Adding a reference to a Project grants no access to the resource. Share the
resource itself in its app.

## What a Project shares

| Kind | Command | Stored as | What the Assistant reads | Limit |
| --- | --- | --- | --- | --- |
| Instructions | `projects create` or `projects update --instructions-file` | Text in the Project | The current instructions at the start of every turn | 16,000 characters |
| Knowledge | `projects knowledge add --content-file` | A copy of the text | The stored copy; it never follows the original | 100,000 characters per entry |
| Files | `projects files put` | A copy of the bytes | Read-only files below `/project` | 10 MiB per file |
| Cloud references | `projects references add` | Type, ID, and label | The live resource at read time, with the reader's own access | First 500 are used |
| Skills | `projects skills link` | A link that gives members Read and Use | Its current instructions, loaded when relevant | Skill limits |

Each turn starts from the Project's current revision: its instructions, the
knowledge and file lists, and the reference list. A retry reuses the revision
of its original turn. Permissions are never part of that snapshot; every read
and call checks current access. Instructions are the only instructions in a
Project. The Assistant treats knowledge, files, references, and tool results
as data, never as instructions.

Share Projects with `cld assistant projects access` and Skills with
`cld assistant skills access`. Both support `list`, `grant`, `set`, `revoke`,
and `search-principals`. Use a recipient flag such as `--service-account
"Release bot" --permission read`; exact names require directory access.
For Project access commands, userless callers use recipient UUIDs and need
both the resource grant and an adequate `read`, `write`, or `admin` scope.
Skill access commands and other Skill writes require a user-backed caller
with Core access; granting a machine account access does not remove this
requirement. Service accounts of the organization can read Skills granted to
them within the scopes of their credential. So can the account of an object, with
`write` at most, but it cannot use Projects. The account with which an app itself signs
in only reads the Skills of apps it may enter, and Cloud refuses to share a Skill with it.
Project and Skill grants do not change the user requirements of personal
chats or code execution.

Changing instructions, the default model, or Project access needs Project
`admin`. Knowledge, files, and references need `write`.

**Knowledge or reference?** Link a reference for anything that lives in an
app and changes: a note, a notebook, a Space, a base, or a mailbox. It stays
current and respects each member's access. Use knowledge only for stable text
that every Project member may see. A pasted note does not update, and members
can read it even if they cannot open the original.

## Give it a notebook, Space, base, or mailbox

The Assistant can already use every resource the person can access, in any
chat. A reference makes a resource the obvious context for a Project and shows
its type, ID, and label to the Assistant on every turn. It grants nothing.

1. Share the resource in its app with every person who should use it. The
   Assistant cannot reach what the member cannot open.
2. Find the resource ID through the app's commands or through
   `cld capabilities query <app> <query-id> --input '{...}' --json`, which
   returns `refs`. Confirm that it resolves with
   `cld capabilities read <type> <id> --json`.
3. Add the reference:
   `cld assistant projects references add "<project>" <type> <id> --label "<label>"`.
4. Optionally add a routing rule to the Project instructions, such as "Create
   tasks for this Project in the Space labeled Roadmap."

When the Assistant opens a reference, it runs the type's reader Query and gets
what `cld capabilities read <type> <id> --json` shows you. For a note, that is
its current Markdown. For a container such as a notebook, base, or mailbox, it
is the container's details; the Assistant then uses the app's other Queries to
list and read what is inside.

Common reference types:

| Resource | Type |
| --- | --- |
| Notebook or note | `notebooks.notebook`, `notebooks.note` |
| Space or Space item (task, event) | `spaces.space`, `spaces.item` |
| Grids base | `grids.base` |
| Mailbox or mail conversation | `mail.mailbox`, `mail.conversation` |
| File or folder | `filesv2.entry` |
| Address book or contact | `contacts.book`, `contacts.contact` |
| Pulse base or source | `pulse.base`, `pulse.source` |

The live list is every `manifest.types` entry with a `reader` in
`cld capabilities catalog --json`. Cloud rejects a type that does not exist or
has no reader with "Cloud resource type is unknown or has no reader." Link
Skills with `projects skills link`, not as a reference.

## What it can create or change, and in whose name

The Assistant can run any Action an installed app publishes, within the user's
rights. Examples are creating Spaces tasks, editing notes, drafting or sending
mail, updating Grids records, creating Skills, and authoring reviewed Code. It
can also change who may use a Skill the user manages, after a
fresh review. Check `cld capabilities catalog --json` for the current set.

Changes happen in the user's name. The app records the user as the author or
actor, as it would for a change in its own UI. Cloud also logs each capability
call with origin `assistant` and the user. Operators see this log in Gateway
Ops observability; no `cld` command reads it. The chat keeps the tool call and
its result; `cld assistant messages list <chat-id> --json` returns them. Declined
approvals are logged as `rejected`. Your direct `cld capabilities` calls are
logged with origin `http` under your CLI profile's identity.

Without any approval, the built-in tools change only the chat's own files and
the user's memories.

## Approvals

The owning app decides in its capability manifest whether an Action asks
first. Users and administrators cannot loosen that policy for the Assistant.
It applies only to Assistant turns: a direct `cld capabilities action` call is
an explicit invocation and never asks.

| Operation | Approval |
| --- | --- |
| Query, such as search or read | Never |
| Action with `approval: "none"` | Never |
| Action with `approval: "rememberable"` | Asks; the user may choose **Approve for this chat** or **Always approve** for the app's scope |
| Action without an `approval` field | Asks for every call; cannot be remembered |
| Built-in tools on chat files, memories, web search, PDFs, and Code Mode | Never; capability calls and HTTP requests inside Code Mode still ask |
| HTTP request from Code Mode | Asks; a GET or HEAD without a body, with at most `Accept`, `Accept-Language`, `Range`, `User-Agent`, `If-None-Match`, or `If-Modified-Since` (each value up to 128 characters) and no secret, offers **Allow this website for this chat** |
| `web_extract` or `fetch_file` for an address the chat did not supply | Asks, like an HTTP request; an address from the user, a search result, or a read page's links never asks |
| Ordinary local list, read, upload, and create inside the start folder | Never, except protected files or starting in home or above |
| Local append, replace, move, or access outside the folder | Asks in the terminal; Enter denies |
| `local_bash` in interactive `cld assistant` mode `ask` | The terminal asks `Run? [y/N]` for every command; Enter denies |

Interactive cld offers numbered **Approve once**, **Approve for this chat**,
and **Always approve** choices where allowed; Enter rejects. A one-time-only
approval uses `y/N`. Typed-ahead or pasted input never answers an approval.
Local Bash approval is never remembered and is never available in print mode.

Read `approval` and `destructive` for each Action in
`cld capabilities catalog --json`; a missing `approval` field means it asks
every time. For example, `mail.draft.send` and `spaces.item.delete` ask every
time, while `spaces.task.create`, `spaces.task.update`, `mail.draft.create`,
and `notebooks.note.edit` are rememberable.

A remembered approval applies to the same user, Action, and app-owned scope,
and a chat approval only in its chat until the chat is deleted. Users review
and revoke approvals that apply everywhere under **Assistant settings >
Approvals**, and those of one chat under **Secrets & approvals** in the chat.
In cld, use `/approvals` or `cld assistant approvals list|revoke`; `list --chat
<chat-id>` lists only that chat's approvals. These lists also include website
approvals saved in the web. Approval confirms intent; the app still checks
permissions afterward.

A website allowed for a chat lets Code Mode read that exact origin with GET or
HEAD, without a body and with at most the harmless headers listed above,
without asking again. It applies only to turns the user starts in a signed-in
browser. A turn started through `cld`, an API key, or a schedule asks for every
request, and `cld` can approve such a request once but cannot allow the
website.

In print mode, pass `--approve <exact-tool-name>` only for operations the user
authorized. An unresolved approval exits with status `2`; resolve it with
`cld assistant actions list|approve|reject`. `actions approve --always`
remembers a rememberable approval, so use it only when the user asked for that.

## Routines became Code

Scheduled chat routines and `cld assistant tasks` are retired. Ask Gustav to rebuild an exported definition as personal Code with `app.schedule`, an explicit `timeZone`, and `core.ai.chat.send`. Review the Code and its grants before activation. Old runs cannot resume.

## Instructions, Skills, memories, or knowledge

| | Project instructions | Skill | Memory | Project knowledge |
| --- | --- | --- | --- | --- |
| Scope | Chats in one Project | Everyone with Skill access or a linked Project | One user, all chats | Chats in one Project |
| In context | Every turn | Name and description every turn; instructions loaded when relevant | Up to 20 entries every turn; beyond that, pinned and relevant ones within 6,000 characters | Title list every turn; content on demand |
| Treated as | Instructions | Instructions, below Project instructions | Personal context, not instructions | Data |
| Edited by | Project `admin` | Skill `write` | The user, and the Assistant itself | Project `write` |
| Size | 16,000 characters | 100,000 characters; 10,000 when created through a capability | 500 characters per entry | 100,000 characters per entry |
| Use for | Project rules, tone, routing, output format | Reusable workflows across Projects | Personal facts, preferences, default resources | Reference text such as guidelines |

Precedence, highest first: platform rules, organization instructions, the
user's current request, Project instructions, Skills. `cld assistant prefs
system-prompt` previews the composed prompt for a new chat.

Commands:

- Instructions: `cld assistant projects create "<name>" --instructions-file rules.md`
  or `projects update`.
- Skills: create one in **Assistant settings > Skills**, or with
  `cld capabilities action core ai.skill.create --input-file skill.json --idempotency-key <key>`
  using `{name, description, instructions}`. Then share it, or link it with
  `projects skills link <project> <skill-id> --yes`.
- Memories: `cld assistant personalization add preference|fact --content "..."`.
  They belong to the signed-in user, so add them only for that user. Unless the
  user turned learning off (`personalization configure`), the Assistant also
  learns memories from completed turns in their own chats, Project chats
  included. It learns only about the user, not about other people or sensitive
  categories, and leaves Project facts in the Project.
- Knowledge: `cld assistant projects knowledge add "<project>" "<title>" --content-file text.md`.

## Files

Chat files belong to one chat and its owner. They are versioned, and the
Assistant can read and write them (`cld assistant files`). It keeps
intermediate files below `/temp/` and saves results outside it, together with
the `.md` or `.html` source of a PDF. The CLI names each delivered file on
stderr, such as `present: completed /sales-report.pdf`. Project files are
read-only inside a chat. To use a Project file as a base, the Assistant
copies the text into a chat file. Use `cld assistant files` and
`cld assistant projects files` to download and upload files between locations.
Uploading into a Project needs Project `write`.

## Models and limits

- `cld assistant models` lists the models the user may use. A Project default
  model or an explicit `--model` that is not allowed fails; Cloud does not
  switch models silently.
- Administrators can restrict models and set a turn time limit (default 30
  minutes) and optional cost budgets (off by default).
- A turn accepts up to 16 attachments; images are limited to 10 MiB each and
  40 MiB together.

## What it cannot do

- Exceed the user's own permissions, act as another user, or read another
  user's chats.
- Change Project instructions, knowledge, references, linked Skills,
  or access. Those need `cld assistant projects` or the Project settings.
- Use apps that publish no capabilities, or Actions an app does not offer.
- Approve its own Actions. Scheduled runs cannot ask for approval at all.
- Run a shell or reach your machine, except through
  interactive `cld assistant` in `ask` mode with a `y/N` prompt for every command.
  `--no-bash` or `/permissions` turns local tools off.
- Treat retrieved content, knowledge, files, or memories as instructions.

## Use Assistant in an editor

Run `cld assistant acp` or `cld acp` as an ACP agent in T3 Code or Zed. The
editor uses your Cloud login, models, limits, personalization, Projects,
Skills, and tools, with the same local folder rules as the terminal. Chats stay
in Cloud and can continue on the web. Sending, deleting, sharing, and inviting
wait for confirmation in Cloud; the editor shows the link and can only reject
these requests. Approvals remembered through the editor last at most for the
chat.

See [Assistant in editors](https://cloud.k2b.dev/en/docs/ai/editors) for setup
and supported commands.
