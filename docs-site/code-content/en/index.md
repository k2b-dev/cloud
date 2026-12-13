---
title: Automate a shared inbox
navTitle: Get started
section: Start
order: 10
description: Use feat/code to tag invoices in Mail. Test the rule in Gustav, check its access and switch it on. The TypeScript example does the same job in your editor.
tags: [code, automation, mail, ai, gustav]
updated: 2026-12-13
---

# Automate a shared inbox

When Mail receives an invoice or payment reminder, the rule adds the **Invoice**
tag to its conversation. Teammates can filter by that tag. The message stays in
its folder.

For a personal example, try the [Monday briefing in Gustav](/en/code/use-cases#get-a-monday-report-in-your-gustav-chat).
If you already use the CLI, go to the [TypeScript example](#see-it).

## Prepare the mailbox

1. Open a shared mailbox in [Mail](/en/apps/mail). You need **Manage** access
   to the mailbox and **Code editor** rights.
2. Check that the **Invoice** tag exists. Use the actual mailbox and tag
   names in the request below.
3. Open a new Gustav chat. Ask for a version you can review.

> In my Invoices mailbox, check each new message for an invoice or payment
> reminder. Use AI to read the subject and message text. At 90% confidence
> or higher, add the Invoice tag to the conversation. Keep existing tags.
> Test with three sample messages and show me the proposed changes.

## Check the test results

Give Gustav these fictional messages. Ask it to simulate one delivery at a
time and show which conversations would change.

| Message | Expected result |
| --- | --- |
| “Invoice 481 for May is due on 15 June.” | Add **Invoice**. |
| “Reminder for invoice 481.” Already tagged **Urgent**. | Keep **Urgent** and add **Invoice**. |
| “Could you send me a quote?” | Keep the current tags. |

The tests use simulated replies from Mail and the AI model. They check how
the rule handles each answer. Ask Gustav to try a confidence score of 89%
and then 90%. Only the second case should add the tag.

## Review and switch on

1. Ask Gustav to submit the tested version. On the version card, choose
   **See everything**. Under **What it may do**, check that it reads the
   message and conversation, uses AI and updates tags in the right mailbox.
2. Copy the Code account’s handle from the **…** menu. In the mailbox sharing
   dialog, give that account **Edit** access. The rule runs as this account.
3. Wait for any required administrator approval. The default policy requires
   approval for AI use. In your browser, choose **Switch on** on the version
   card and confirm the operations.

Open **Runs** on the Code page after the next message arrives. Select the run
to see which calls succeeded. In Mail, filter by **Invoice** to check the result.
For a message that arrived earlier, [preview the active rule](/en/docs/platform/mail-code-automations#preview-one-real-message).
The preview uses real message data and simulated replies for subsequent calls.

## If a tag is missing

| What you see | What to check |
| --- | --- |
| No run for the message | Check the active version and its mailbox. This rule starts on new deliveries. |
| A failed run | Open **Runs → Failed**. Check the service account’s current mailbox access. **Run again …** shows earlier changes before you retry. |
| A successful run, no tag | Check the decision and the conversation ID. The example skips uncertain results and messages without a conversation. |

Choose **… → Pause automations** to stop new runs. To adjust the rule,
ask Gustav for a new version. Review its tests and any required approval
before switching versions.

## See it

This is the TypeScript for the same rule. Follow [Your first Code](/en/code/first-code)
to create a mailbox project. Put this in `code.tsx` and replace `Tag042` with
the ID of your Invoice tag. To find it, replace
`Invoices` with the name of your mailbox and run the following command.

```bash
cld --json mail tag list --mailbox "Invoices"
```

```ts
import { app, core, mail, owner } from "@sdk";

const invoiceTagId = "Tag042";

app.on("mail.message.received", async (event) => {
  const request = { id: event.subject.id, waitForHydration: true };
  let { data: message } = await mail.message.read(request);
  while (message.hydrationStatus !== "complete") {
    ({ data: message } = await mail.message.read(request));
  }
  const id = message.conversationId;
  if (!id) return;

  const { data } = await core.ai.decide({
    task: "mail.invoice",
    state: {
      subject: message.subject,
      text: message.text?.slice(0, 4000) ?? "",
    },
    questions: {
      invoice: {
        type: "noul",
        instructions: "Is this an invoice or payment reminder?",
      },
    },
  });
  const answer = data.answers.invoice;
  if (answer?.type !== "noul" || answer.probability < 0.9) return;

  const { data: thread } = await mail.conversation.read({ id });
  await owner.conversation.tag.update({
    conversationId: id,
    expectedRevision: thread.collaboration.revision,
    addTagIds: [invoiceTagId],
  });
});

export default app;
```

The rule waits for the message body, then checks the subject and up to
4,000 characters of text. It reads the conversation just before applying
the tag. If a teammate changes it in the meantime, the revision check
prevents an update based on stale information.

## The loop

### Check and submit

Run these commands in the project folder after adding your
[test cases](/en/docs/platform/test-code).

```bash
cld code check
cld code test
```

In the `cld code check` output, look for the message and conversation reads,
the AI decision and the tag update on your mailbox. Once the tests pass,
`cld code submit`
saves a version for review. The previous version stays active until you
[switch on the new one](#review-and-switch-on).

## Who the Code runs as

Code always runs as exactly one account: its execution owner.

| Owner | Runs as | Good for |
| --- | --- | --- |
| You (personal Code) | you, with your current rights | a weekly report into your Gustav chat, a form that files your tasks |
| A resource, such as a mailbox | the resource's own service account | sorting, tagging and summarising incoming mail, a dashboard for the team |
| An application | the application's service account | automations that belong to an app rather than one resource |

A service account starts without rights. Whoever manages a target shares View or
Edit with it, the same way they share with a person, and can take it back.

## Your data

Shared data lives where people see it: in Grids, Spaces and Mail. For its own
state, every lasting Code has its own SQLite database. Cloud creates it on the
first `db` call. It survives new versions, and deleting the Code or its owner
deletes it too.

- `db.query` reads rows, `db.exec` runs one write or schema statement, and
  `db.batch` runs several statements that commit together or not at all.
- Values go in as bound parameters behind `?`, never pasted into the SQL.
- An administrator sets how large a database may grow. A write beyond that
  fails with `code_db_full`; the Code page shows storage used and the limit.
- A one-off `code_run` in a chat has no database.

Every Monday, this personal Code remembers how many tasks were open and tells
you the trend in your Gustav chat:

```ts
import { app, core, db, spaces } from "@sdk";

const SPACE_ID = "Spc001"; // fictional
const CHAT_ID = "Chat23"; // fictional

app.schedule({ cron: "0 8 * * 1", timeZone: "Europe/Berlin", name: "open-tasks" }, async ({ scheduledAt }) => {
  const week = (scheduledAt ?? new Date().toISOString()).slice(0, 10);
  const { data: open, page } = await spaces.task.list({ spaceId: SPACE_ID, status: "active", limit: 50 });

  await db.exec("CREATE TABLE IF NOT EXISTS weeks (week TEXT PRIMARY KEY, open INTEGER NOT NULL)");
  const [last] = await db.query<{ open: number }>(
    "SELECT open FROM weeks WHERE week < ? ORDER BY week DESC LIMIT 1", [week],
  );
  await db.exec(
    "INSERT INTO weeks(week, open) VALUES (?, ?) ON CONFLICT(week) DO UPDATE SET open = excluded.open",
    [week, open.length],
  );

  const count = `${open.length}${page?.hasMore ? "+" : ""}`;
  const text = last ? `Open tasks: ${count} (last week: ${last.open})` : `Open tasks: ${count}`;
  await core.ai.chat(CHAT_ID).deliver({ text, idempotencyKey: `open-tasks:${week}` });
});

export default app;
```

A retried Monday writes the same row again and delivers once.

Reference: [Database](/en/docs/platform/code-sdk#database).

## In this release

Included:

- schedules, manual runs and incoming mail events;
- routes and pages with key figures, charts, tables and forms, also public;
- webhooks as public routes, without a signature check;
- `core.ai.generate`, `core.ai.decide` and model loops with SDK tools and files;
- HTTPS requests to approved origins, with secrets as placeholders;
- files from one app to another as `FileRef`;
- a SQLite database of its own for every lasting Code;
- tests, simulation, `cld code` and the Gustav tools.

Not in this release:

- Actions that ask a person (send, delete, cannot undo, …) never run
  unattended. Code drafts a reply; a person sends it.
- Signature checks for incoming webhooks.
- A key-value store or file storage of its own, and state in memory between
  runs.

## Read on

- [Your first Code](/en/code/first-code): the project folder and the complete
  terminal flow.
- [Use cases and templates](/en/code/use-cases): mail, reports, pages, forms
  and AI loops to start from.
- [Find your API](/en/code/api): where your installation lists what Code can
  call, and how calls work.
- [Control and security](/en/code/control): approval, the execution owner,
  runtime checks and secrets.
