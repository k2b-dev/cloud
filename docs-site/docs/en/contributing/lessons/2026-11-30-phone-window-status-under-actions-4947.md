### A phone window's status line ran under its actions

- **What happened:** At 390 px a Mail draft's window showed "von Absender auswählen · Gespeichert" under its Send button whenever no sender was chosen yet. The line was longer than the room left beside Send.
- **Root cause:** On a phone `FloatingWindow` stacks title and status in a column with `align-items: flex-start`, so each child takes its content's width. The title had `max-width: 100%`, but the status line did not, and Mail lets that line overflow so that the sender trigger's focus ring stays whole.
- **Error class:** In a flex column with `align-items: flex-start`, a child sizes to its content and ignores the column's width unless it is bounded itself.
- **Guard:** The phone sheet bounds the status like the title (`packages/ui/src/styles/layout-parity.css`). `mail-v2.browser.test.ts` ("on the phone a draft's head keeps sender and save state before Send, even with no sender chosen") measures at 390 px, with no sender chosen, that the status ends before the actions. It failed by 22 px without the bound.
