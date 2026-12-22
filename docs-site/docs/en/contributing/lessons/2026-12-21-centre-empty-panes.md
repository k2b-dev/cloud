### An empty pane stopped short of the bottom on phones

- **What happened:** With a floating action, an empty upload pane used only 352 of the available 900 pixels. In a workspace without a split, the picture and its caption sat 24 pixels too high.
- **Root cause:** The stacked split kept the pane at its content height. The empty state also added bottom padding for the action even though the scroll area already reserved its space.
- **Error class:** A child and its container account for the same space twice.
- **Guard:** `placeholders.browser.test.ts` checks the pane height and the centre of the picture and caption against the available workspace. It covers a single pane, a split with one visible pane, and a split without a floating action at three widths.
