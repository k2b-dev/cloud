### A record's name on the phone was cut after one line

- **What happened:** On the phone, Grids showed a finalised invoice as "RE-2026-00213 · Mia Lindq…" and folded its "Stornieren" into the "…", although two lines would have held the whole name beside the deed. A deed's words already take a second line before they end in "…" (03.12.); a record's name did not.
- **Root cause:** The head's name was one line at every width, and the fold measured it at its whole width on one line, so a name longer than the phone's row always folded the deeds and was still cut.
- **Error class:** Fixed parts beside shrinking text.
- **Guard:** On the phone the name takes two lines, then "…", and its title says it whole. The fold reads the name's lines from the stylesheet (`--k2-name-lines`) and tries the width that each fold leaves it, with whole words, so a deed folds only for a name that two lines cannot hold. `record-head-fold.browser.test.ts` checks five names at 320 and 390 px, one line at 1440 px, the title and that the head keeps the height it was first laid out in. The Grids record test presses "Stornieren" beside the invoice's name on the phone.
