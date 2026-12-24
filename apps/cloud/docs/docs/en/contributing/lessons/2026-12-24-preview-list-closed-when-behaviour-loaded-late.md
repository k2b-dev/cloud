### A preview closed its own list when the behaviour loaded late

- **What happened:** The documentation shows some `Select` variants with an open list. The list opened and closed by itself. A test of the switch beside the preview passed in the pull request that added it and failed in a WebKit run of the next one.
- **Root cause:** The preview suppressed `focus()` for a fixed 100 ms while it opened a component, so that the reader kept the focus. A component that loads its behaviour on the first use focuses its field only afterwards. On a slow load that focus came after the 100 ms, and the preview then dropped it with `blur()`. A list closes when its field loses the focus within the same window.
- **Error class:** A fixed delay stands in for "the component is ready", although the component loads its behaviour on the first use.
- **Guard:** The preview waits until the component reports the wanted state, and then gives the focus back to the page around it. The browser test runs the variants with and without a search field, once with every script 300 ms late, and checks that the list is still open afterwards. No repository rule: a rule cannot tell which delays wait for loaded code.
