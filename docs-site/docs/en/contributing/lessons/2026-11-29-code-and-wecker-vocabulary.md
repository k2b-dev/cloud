### Gustav called a script's message an "Automation"

- **What happened:** The panel names its two tabs "Code" and "Wecker", but a message that Code wrote into a chat read "Von Automation „…“" in the chat and "Automation „…“" in the queue. An alarm's budget was "Tagesbudget für Automationen". The person saw a third word for the same two things.
- **Root cause:** The strings were written before the panel settled its words, and nothing tied the chat, queue, and alarm texts to them.
- **Error class:** User-facing words for one concept drift apart across surfaces that are translated in separate message catalogs.
- **Guard:** `packages/assistant/src/frontend/code-vocabulary.test.ts` pins the queue's and the alarm budget's words and `packages/cloud/src/approvals/messages.test.ts` an approval's source, in German and English, and both reject "Automation" there. The chat, queue and Code view render tests read "Von Code „…“", "Code „…“" and "Aus Code „…“".
