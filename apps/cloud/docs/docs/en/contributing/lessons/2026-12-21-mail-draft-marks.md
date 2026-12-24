### A draft label disappeared when a conversation had several states

- **What happened:** Mail cut off the draft label in a wide inbox. On a small phone the label wrapped across the subject and preview.
- **Root cause:** All status labels, the tag, two icons and an avatar competed for one fixed space. The draft label could shrink to zero width.
- **Error class:** A virtual row with a fixed height cannot accommodate an unbounded line of labels.
- **Guard:** `mail-v2.browser.test.ts` checks the whole word, cell boundaries and selection in five layouts with a long subject and several states, including two layouts with an open reader.
