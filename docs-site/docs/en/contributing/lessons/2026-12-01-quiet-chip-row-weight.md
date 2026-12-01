### Quiet state colours must preserve row typography

- **What happened:** Quiet warning and failure chips introduced a third size and weight pair in a row's states slot.
- **Root cause:** Status-specific CSS added weight 500 while the row already used two type styles. The visual guidance contradicted its two-style rule.
- **Error class:** A child state variant overrides the typography of its composition.
- **Guard:** `quiet-state.browser.test.ts` checks in Chromium and WebKit that quiet warning and failure chips inherit the row weight and that a row with both uses at most two size and weight pairs. The look reference states the same rule for rows and states.
