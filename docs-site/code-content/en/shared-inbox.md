---
title: Automate a shared inbox
navTitle: Automate a shared inbox
section: Start
order: 25
description: Use feat/code to tag invoices in Mail. Test the rule in Gustav, check its access and switch it on. The TypeScript example does the same job in your editor.
tags: [code, automation, mail, ai, gustav]
updated: 2026-12-13
---

# Automate a shared inbox

When Mail receives an invoice or payment reminder, the rule adds the **Invoice**
tag to its conversation. Teammates can filter by that tag. The message stays in
its folder.

For a personal example, try the [Monday briefing in Gustav](/en/code/use-cases#get-a-monday-report-in-your-gustav-chat).
If you already use the CLI, go to the [TypeScript example](#write-the-rule-in-typescript).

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
   approval for AI use. In your browser, open the version card,
   choose **Switch on** and confirm the operations.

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

## Write the rule in TypeScript

Follow [the CLI walkthrough](/en/code/first-code)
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

## Check and submit

Run these commands in the project folder after adding your
[test cases](/en/docs/platform/test-code).

```bash
cld code check
cld code test
```

In the `cld code check` output, look for the message and conversation reads,
the AI decision and the tag update on your mailbox. Once the tests pass,
`cld code submit` saves a version for review. The previous version stays active until you
[switch on the new one](#review-and-switch-on).
