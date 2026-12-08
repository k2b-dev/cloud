### A lookup without matches showed a list without options

- **What happened:** axe reported `aria-required-children` in K1's dialogs when the search failed: the lookup's listbox held only the empty group "Treffer".
- **Root cause:** the group of matches stood in the listbox in every state, also while it had no option to hold.
- **Error class:** a container role rendered before it has the children its role requires.
- **Guard:** the listbox stands only while it holds options; the matches' head stays in place. `lookup-states.browser.test.ts` runs axe on a failed, empty, chosen and found lookup.
