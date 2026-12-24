### The empty inbox offered two ways to start a message on phones

- **What happened:** An inbox cleared today showed the envelope for an empty mailbox. On a phone, the sentence and the floating button both offered to write a message.
- **Root cause:** After the compose action moved into the sentence, the check for a floating action still looked for a separate button. The inbox also used the same illustration for new and completed work.
- **Error class:** A responsive action has two owners after a change in presentation.
- **Guard:** `mail-v2-empty.browser.test.ts` checks the link and the floating button across width changes and read-only access. The render tests distinguish an empty mailbox from completed work.
