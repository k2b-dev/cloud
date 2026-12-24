### A label stood higher than the action beside it

- **What happened:** In a list of facts, "Contact" stood 4 px higher than its text action "Change contact". The row was 40 px high between rows of 32 px. Beside a face the label stood 6 px too high.
- **Root cause:** The action is a button of 28 px in a line of 20 px. It stretched the line of the value, so its words moved down, and the label kept its place.
- **Error class:** A control that is higher than a line of text stretches that line, and its words leave the baseline of the words beside it.
- **Guard:** `packages/ui/src/v2/facts-baseline.browser.test.ts` compares the baselines of each label and the first line of its value, with a mouse and with touch, at 390 px and on a wide screen. It also checks the height of each row, and that a button takes taps on 44 px without covering the next button.
