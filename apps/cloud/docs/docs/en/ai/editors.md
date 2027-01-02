---
title: Assistant in editors
navTitle: Editors (ACP)
section: AI
order: 1035
description: Run Cloud Assistant in T3 Code or Zed with cld acp.
tags: [ai, assistant, editors, acp, cli]
updated: 2026-12-29
---

# Assistant in editors

Run `cld acp` as an Agent Client Protocol (ACP) v1 agent in editors such as
T3 Code and Zed. It uses your Cloud login, models, usage limits, personalization,
Skills, and Cloud tools while working in the editor's project folder.
Chats stay in Cloud, where you can continue them on the web.

The local folder rules are the same as in the terminal: local tools, AGENTS.md,
Skills, folder trust, and file access follow
[Work with a local folder in cld](/en/apps/assistant/automation#work-with-a-local-folder-in-cld).
An editor with form support asks whether to trust the folder through a form.
Without form support, the editor can load the folder's instructions only for
the current session, because it can answer permission prompts automatically.

## Set up cld

Install `cld`, then sign in:

```bash
curl -fsSL https://<your-cloud>/cli | sh
cld login --server https://<your-cloud>
```

Accept the Assistant plugin installation when offered, or install it yourself:

```bash
cld plugins install assistant
```

For an older installation, run `cld plugins update`. Sign in with `cld login`,
not an API key. Check that the command is available with `cld acp --help`.

When the editor reports that you need to sign in, run `cld login` in a
terminal and start a new thread. The editor does not need a restart: every new
or resumed thread reads the profile again.
If `acp` is reported inactive, use `assistant` and `acp` as the editor's two
arguments instead.

## Add Cloud to T3 Code

1. Open **Settings → Providers → Add provider → Local ACP command**.
2. Set the executable to `cld` and the argument to `acp`.
3. Start a thread with that provider and choose the folder as the thread's
   project folder.
4. Pick a model in the model picker. **Cloud default** uses Cloud's default.

For a named cld profile, put these arguments before `acp`, one per line:

```text
--profile
<name>
acp
```

If T3 Code cannot find `cld`, run `command -v cld` in a terminal and use that
full path as the executable.

## Add Cloud to Zed

Add a custom agent under `agent_servers` in `settings.json`:

```json
{
  "agent_servers": {
    "Cloud": {
      "type": "custom",
      "command": "cld",
      "args": ["acp"]
    }
  }
}
```

For a named profile, use `"args": ["--profile", "<name>", "acp"]`.
Select Cloud for the thread and choose its model in the model picker.

## Choose how approvals work

The editor's mode decides local questions and Cloud approvals that can be
remembered. In T3 Code, **Full access** approves them without asking;
**Supervised** asks; **Auto-accept edits** accepts appends and moves and asks
for the rest. Writing or moving a file that becomes instructions for the
assistant, such as `AGENTS.md` or a file under `.agents`, is never sent as an
edit, so this mode still asks for it.

In a chat that several people use, an Action that **Full access** approves runs
without anybody seeing a card first.

Actions that cannot be undone or reach other people, such as sending mail,
deleting, sharing, or inviting, always wait for confirmation in Cloud. The
editor can only reject them, and shows the link to the web chat. Choosing
**Confirm in Cloud**, including an automatic choice in Full access, leaves the
request waiting until you confirm or reject it in Cloud, or on a device paired
with [Cloud Login](/en/apps/cloud-login).

Local Bash commands, replacing a file, and writing or moving a file that
becomes instructions for the assistant ask through a form that reaches a
person even in Full access when the editor supports forms. Without form
support, Assistant cannot run local Bash commands in the editor: an editor
can approve its permission prompts automatically, and a command runs with
your local access, including your `cld` login. Replacing a file and writing
instructions then use the editor's permission prompt.

Remembered approvals from an editor last at most for that chat. Use
`/approvals` to list and revoke them. See [Tools and approvals](/en/docs/ai/tools-and-approvals)
for Cloud's approval rules.

## Read results in the editor

| Result | What appears |
| --- | --- |
| Replies and thinking | Streamed text |
| Tool calls | Calls with their current status and, once finished, what they returned. A result over 16,000 characters is shortened and says so; the web chat has all of it |
| New files | A diff of the new file, up to 16,000 characters |
| Working checklist | The editor's plan |
| Cards and charts | Text and Markdown tables |
| Secrets and file previews | A link to the web chat |
| Surveys and drafts | Forms when supported; otherwise Assistant can ask or show the draft in chat. An edited draft over 20,000 characters is not sent, and Assistant asks what to shorten |

## Use chat commands

| Command | Use |
| --- | --- |
| `/web` | Show the link to this chat in Cloud |
| `/usage` | Show usage shares and reset dates |
| `/approvals [number]` | List remembered approvals or revoke one |
| `/skills` | List local and Cloud Skills |
| `/<skill> [message]` | Select a Skill for the next message, or use it immediately with a message |

Choose models in the model picker. Local Skills need local tools enabled in
the cld profile.

## Continue a session

A new editor thread creates its Cloud chat with the first message. `cld`
remembers which chat and folder each of the newest 1,000 editor threads uses,
outside the cld profile.

The thread list shows only open chats that an editor used in this project
folder: a turn is running, an approval or question waits, or an answer waits
for you. Finished chats, chats from other folders, and chats started on the
web stay out of the list. Showing a reply in the editor counts as reading it,
as opening the chat on the web does.

Opening a thread shows the chat's recent history: the newest 100 messages,
including tool calls and their results. An older chat starts with a link to
its full history in the web chat. If a turn is still running, the editor says
so, and Assistant follows that turn before sending your next message. Local
steps follow the recovery rules below.

Open any other chat by its chat ID, where the editor lets you open a session
by ID. The ID is the `conversation=` value of the chat's web link, which `/web`
shows. An editor that resumes instead of opening a session continues the chat
without its history.

Closing the editor or one of its threads does not stop a Cloud turn. Open the web chat to continue
or answer a pending request. Use the editor's Stop action to cancel a turn.
Stop always ends the editor's turn, also without a connection; the turn may
then keep running in Cloud until you stop it in the web chat. A Stop before
the message reaches Cloud sends nothing.

If your login expires while Assistant reconnects, the editor asks you to sign
in again. The turn may keep running in Cloud; check the web chat before
starting it again. Run `cld login` in a terminal, then start a new thread.
Temporary connection, maintenance and token-refresh failures keep reconnecting.
Older cld hosts without a distinct sign-in error also keep retrying; use Stop
if the connection cannot recover.

A downloaded file appears at its chosen local path only after the download
finishes. A failed download leaves no partial file there, and a file created at
that path during the download is preserved.
If the folder does not support hard links, saving a new file fails and asks
you to choose another folder.

`cld` does not start the same local step twice on this computer, also after a
restart or with two editors, as long as they share your user account and state
folder and run this version or newer. This covers Bash, writes, downloads,
and moves. If its result does not reach Cloud, the next message sends the saved
result again. A resent Bash result can omit the previous session's full output
file; it says when that output is unavailable.

If `cld` stops while a step runs, its outcome is unknown: `cld` says so and
does not repeat it. Check the files or the command, which may still be running.
Assistant can still request a new step. Opening the same chat on another
computer is not covered. Restart your editors after updating; an older `cld`
running alongside the new version does not share this protection.

Undelivered local results can contain command output. They stay in your local
state folder until Cloud accepts them or confirms that the call has ended.
See [Local folder rules](/en/apps/assistant/automation#work-with-a-local-folder-in-cld)
for the storage location and access rules.

## Limits

Assistant has no plan mode or other modes; a plan toggle in the editor has no
effect. It ignores MCP servers supplied by the editor and uses Cloud's own
tools. You cannot steer a turn while it runs. Attach at most 16 files per
message. An attached folder is not uploaded: Assistant gets its path and reads
it with the local tools.
