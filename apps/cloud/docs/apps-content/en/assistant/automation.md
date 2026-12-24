---
title: Automate work with Gustav
navTitle: Automation
section: Work
order: 102
description: Run a prompt from cld, review actions, schedule a briefing, and connect an app or editor to a private chat.
tags: [assistant, gustav, automation, cli, code, capabilities]
updated: 2026-12-13
---

# Automate work with Gustav

Use [print mode](#use-assistant-from-the-terminal) for one request from a
script, [Code Mode](#explore-data-with-code-mode) for a calculation in a chat,
and [personal Code](#schedule-a-morning-briefing) for a lasting schedule.
Each uses your current access and can consume your AI allowance.

## Use Assistant from the terminal

Use a [signed-in CLI profile](/en/docs/ai/editors#set-up-cld). Replace `work`
with your profile name. Install the Assistant plugin if needed, then check
that AI is available and list the models you can use.

```bash
cld --profile work plugins install assistant
cld --profile work assistant status --json
cld --profile work assistant models --json
```

Ask for one answer using fictional notes. This creates a private Cloud chat
and exits after the response.

```bash
cld --profile work assistant -p --json \
  "Write one sentence for Sam. Samples arrived Tuesday. Results are due Friday. Reply here only."
```

Look for `"status": "completed"` and check both dates in `text`. Keep
`conversationId` to continue the same chat and `turnId` to inspect that
request. Replace `CHAT` and `TURN` below with the exact IDs, including case.

```bash
cld --profile work assistant messages list CHAT
cld --profile work assistant -p --chat CHAT "Keep both dates and thank Sam."
cld --profile work assistant --chat CHAT --no-bash
```

The last command starts an interactive session with local tools off. Use
`/model` to choose a model and `/project` to change the Project for future
requests. Use `/web` to open the chat and `/exit` to leave the session.
An unsent web draft blocks CLI submissions until you send or clear it in Gustav.

For scripts, `-p` means `--print`. Pass the message as an argument or pipe it
through standard input. Use `--json` for one final result or `--jsonl` for
streamed events. Print mode offers no local tools or folder instructions.
An explicit `--attach ./offer.pdf` still uploads that file to Cloud.

### Resolve a pending request

Exit status `2` means the turn needs attention. Inspect the pending question.
Starting the prompt again could repeat work.

```bash
cld --profile work assistant actions list CHAT TURN
```

Check the target and full preview. For an approval, use the exact approve or
reject command printed for that request. For a browser interaction, open the
chat in Gustav. Then follow the original turn.

```bash
cld --profile work assistant turns watch CHAT TURN
```

In an interactive session, Enter rejects an approval. Depending on the action,
you can approve once, for this chat, or always. The CLI cannot remember a
website. Print mode never creates a remembered approval. Using `--approve`
approves the named tool in advance for that turn. Omit it when you need to
review the inputs.

Use `/approvals` or list saved decisions by scope. Revoking a decision makes
Gustav ask again on the next matching call. Use the ID from the relevant list.

```bash
cld --profile work assistant approvals list
cld --profile work assistant approvals list --chat CHAT
cld --profile work assistant approvals revoke APPROVAL_ID
```

### Find a result and close the chat

For a chat where Gustav produced a PDF, replace `CHAT` with its ID and
`/report.pdf` with the path from the file list. Choose an unused output path
to avoid overwriting a local file. Marking a chat done keeps its files and
history.

```bash
cld --profile work assistant chats list --lifecycle active --json
cld --profile work assistant files list CHAT
cld --profile work assistant files download CHAT /report.pdf --out ./report.pdf
cld --profile work assistant chats done CHAT
cld --profile work assistant chats list --lifecycle done --json
```

Use `cld --profile work assistant chats reopen CHAT` to bring it back.
Use `--lifecycle all` for both states. For other commands, run
`cld --profile work assistant help`.

## Work with a local folder in cld

Start in a folder whose contents you can share with Cloud and the model.
Local results, command output, and uploaded files can become part of the chat.
Keep sensitive files outside the folder.

```bash
cld --profile work ai
```

`ai` is an alias for `assistant`. Check the folder and local tool mode on
startup. In the default `ask` mode, Gustav can list, read, upload,
and create ordinary files inside that folder without asking. It asks before
changing or moving existing files, accessing protected paths or other folders,
or writing agent instructions. Starting in your home folder or above requires
approval for every file access.

Every Bash command needs a fresh typed approval. Enter declines. Commands
run as your operating system user with access to your environment except
`CLD_*` variables. If the outcome is unknown, inspect the files before
repeating a command. The web chat can show the history but cannot run local
commands.

- Trust the folder only after checking its `AGENTS.md` and project Skills.
  Use `/skills` to list local and Cloud Skills and `/<skill>` to select one for
  your next message.
- Use `/permissions off` to stop local tools, including pending calls.
  The `/permissions` menu can save your profile default. Start with
  `--no-bash` to disable local tools or `--allow-bash` to select `ask` for one
  interactive session.

## Use Assistant in an editor

Configure T3 Code or Zed to run `cld --profile work acp` with your Cloud login
and the editor's project folder. Use the chat link to continue on the web.
The editor's permission mode can approve some requests automatically. Sending,
deleting, sharing, and inviting still need your decision in Cloud. See
[Assistant in editors](/en/docs/ai/editors) for setup and approval modes.

## Schedule a morning briefing

For a personal reminder in this chat, ask Gustav for an
[alarm](/en/docs/ai/chat-alarms). You can have five per chat. Repeating alarms
run at least 15 minutes apart and need renewal after at most 30 days.

For a lasting briefing, use personal [feat/code](/en/code/first-code).
You need a Cloud member account and access to the sources. Open the private
chat where you want the briefing and ask Gustav to prepare a version.

> Create personal Code for a weekday briefing at 8 am Europe/Berlin time.
> Ask Gustav in this chat for my three most urgent open Spaces tasks with
> links. Flag unavailable sources. Do not edit tasks or send email.
> Test with fictional data and submit the version for review.

1. Choose **See everything** on the version card. Check the destination chat,
   schedule, permissions, and test results. A submitted version is inactive
   until you switch it on.
2. Obtain any required administrator approval. Choose **Switch on** only
   when you want the schedule to start.
3. After the first scheduled run, open **See runs** and check the answer in
   the chat. A successful send can mean the message is still queued.
   Check **Waiting for you** for pending decisions.

In personal Code, `app.schedule` sets the schedule and `timeZone`.
`chat.send` uses the chat bound to the Code. Keep instructions fixed in
`text`, pass changing data in `context`, and reuse the same idempotency key
when retrying one occurrence. See the [Code SDK example](/en/docs/platform/code-sdk#write-to-your-gustav-chat).

If the chat is archived, restore it or use **Choose a chat** to select another
active chat you own. Changing the destination affects future sends. Messages
already queued stay in their original chat. If a scheduled message fails,
check the run and your access. Switching the Code back on cannot replay it.

### Routines became Code

Old routines no longer run. Their messages remain readable. Before
upgrading, save definitions with `cld --profile work assistant tasks export --json`.
Treat the export as private. It contains prompts and destinations. Ask Gustav
to rebuild each routine with an explicit time zone and `core.ai.chat.send`.
Review access and activation again. Follow
[Routines became Code](/en/docs/operations/routines-to-code) for upgrade steps.

## Explore data with Code Mode

Attach a CSV and ask “Group orders by month. Show the total and row count for
each month, flag missing dates, and reconcile the chart with the file total.
Give me the exceptions as a CSV.” Check the source, retrieval time, and
omitted rows before relying on the result.

Gustav can run a one-off script and display tables and charts in the chat.
The `assistant-data-analysis` Skill guides these checks. Gustav can write and
run the script without separate confirmation. External requests and changes
in other apps still follow their approval rules. Use a [private secret
request](/en/docs/platform/code-secrets#ask-for-private-entry-in-gustav)
for credentials.

### Generate PDFs and read financial formats

For a document already in the chat, Gustav can convert Markdown with
`markdown_to_pdf` or a custom HTML layout with `html_to_pdf`. To generate a PDF
from data, use `cloud.pdf.render` with local assets, CSS, margins, headers, or
footers. Rendering blocks remote resources and scripts. Use `cloud.pdf.attach`
to embed a file or the `facturX` option to include invoice XML during rendering.
Download or save the returned `Blob` explicitly. These operations need Gotenberg
and respect its limits and a 64 MiB transfer ceiling. Local text extraction
with `cloud.pdf.read` works without Gotenberg.

For reconciliation, ask Gustav to compare a `camt.052.001.08` bank report with
invoice XML and show unmatched entries. Use `cloud.money` for exact amounts
and await the `cloud.finance` methods for `camt`, `einvoice`, `datev`, and
`sepa`. The invoice reader extracts embedded XML from PDFs. Scans need a
separate reading step. Incoming CII XRechnung can include discounts and
prepayments. Check declared totals and any fields the reader skipped.

An unreadable account balance normally stops the import. If you can process
entries separately, use `await cloud.finance.camt.parse(xml, { invalidBalances: "report" })`
and review each report's `balanceIssues`. An invalid entry amount still stops the import.

Generation supports ZUGFeRD CII EN16931 invoices, credit notes, and
self-billing, including self-billed credit notes. Review tax treatment,
numbering, and payment details. Embedding XML in a PDF/A-3b file does not
certify invoice validity or initiate payment.
The Code Mode Skill includes the full PDF and finance examples.

### AI inside Code Mode

Use `cloud.ai.text` to summarize supplied text, `cloud.ai.classify` to choose
one or several categories, or `cloud.ai.extract` to return structured fields.
Pass the input explicitly. Calls have no automatic access to chat history,
memories, files, or tools. They use your permitted models and personal chat
allowance. Stopping the run cancels pending calls.

## Connect another app

- To open a private draft for review, use
  [`launchAssistant`](/en/docs/ai/chat-runtime-and-streaming#create-a-conversation-draft)
  with text and a Cloud resource reference. The person can edit it before
  sending. A reference grants no access.
- To find an earlier answer, call `assistant.chat.search` and pass the ID of
  an `assistant.chat` result to `assistant.chat.read`. The preview contains up
  to 1,500 characters of the latest answer and five recent results. Scope the
  search to that chat for older messages. `assistant.project.search` returns
  accessible Projects without exposing other members' chats.
- To transfer a file, use `assistant.chat.file.read.v1` with the chat ID and
  path. Pass the single-use reference to an app that accepts the file within
  ten minutes. Cloud checks chat and Project access again at transfer. The
  destination checks write access. Request a fresh reference if the file
  changes or the reference expires.

See [capabilities](/en/docs/platform/capabilities) for cross-app calls and
the [Assistant HTTP reference](/en/apps/assistant/api) for workspace requests.
