### A long compound word ran past the end of its step

- **What happened:** A `Steps` label that was one long German compound, such as a regulation's name, ran past the end of its step in a narrow column and on the phone, under the next step's area and out of the way (#6119).
- **Root cause:** `.k2-step-label` set neither `hyphens` nor `overflow-wrap`. In the folded and phone forms the label is a flex item, whose automatic minimum width is its longest word, so the word could not break and the item overflowed.
- **Error class:** Text in a flex row that the app chooses, without a way to break a word longer than the row.
- **Guard:** `.k2-step-label` breaks with `hyphens: auto` and `overflow-wrap: anywhere`, and the quiet line beside it keeps its words whole. `steps-fold.browser.test.ts` checks in Chromium and WebKit, at 1440 px in a narrow column and at 390 px, that the compound stays inside its step on more than one line, that the page's `lang` reaches it with `hyphens: auto`, and that the quiet line stays on one line.
