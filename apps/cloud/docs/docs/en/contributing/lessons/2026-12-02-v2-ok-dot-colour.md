### Normal OK states drew attention with green dots

- **What happened:** Quiet OK states in dense lists used a green dot although the visual contract reserves colour for problems.
- **Root cause:** The generic OK dot reused the green success token rather than the neutral scale for normal state.
- **Error class:** A colour token was chosen by a state name without checking the visual role.
- **Guard:** `quiet-state.browser.test.ts` checks the OK dot against the neutral grey in light and dark themes, while warning and failure dots retain their colours.
