### A chip beside a status row's count cut the count on the phone

- **What happened:** On the phone the request list's head read "1.204 wart…" beside the chip "1180 warten über eine Woche", also on main. A count in a head must never be cut.
- **Root cause:** `StatusRow` kept its chips at their width and held the lead at about a word beside them (4.5 em), so on a narrow row the chips won and the lead was cut, even where the lead alone fitted the row.
- **Error class:** A shared component that settles a lack of room by cutting the words that carry the statement instead of moving what is secondary.
- **Guard:** Below 600 px of row the lead takes its own width and is cut only where it is longer than the row; chips without room beside it take a line of their own, and the row grows by that line. The `StatusRow` browser tests check this from 580 to 320 px with a long and a short lead, that a line under the lead starts on its edge, and that a row whose chips fit keeps its height; the Accounts test checks the count at 390 px (`scrollWidth <= clientWidth`).
