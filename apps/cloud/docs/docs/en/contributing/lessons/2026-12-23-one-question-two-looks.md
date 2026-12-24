### The same question had two looks

- **What happened:** Files and Notebooks asked before a delete in a dialog with a red edge and a red sign, and on a phone in a sheet. Grids, Spaces and Mail asked in a quiet dialog with one red button. Later, the search dialog of the page header said "No results" in one grey sentence at the top of an empty area, without a way out.
- **Root cause:** `prompts.confirm` and v2's `Dialog.confirm` are two components for one question, and only the second got the new look. Each had tests for itself, and none for the pair. The empty search had a test for its picture and its axis, but not for its place, its title and its way out.
- **Error class:** Two components do one job for the person, and nothing compares them.
- **Guard:** `question-look.browser.test.ts` asks the same question both ways and compares frame, words, colours, shadow and buttons at 1440 and 390 px, in light and dark. The test of the global search measures that the state stands in the middle of the free place and that its way out empties the field and keeps the focus.
