### Respect the destination of a link or form before taking the event

- **What happened:** A link opened in the current view despite the page requesting a new window. A notebook could turn a submit button's POST into a local GET.
- **Root cause:** The link, the page swap and the notebook each checked a different subset of the browser's target and submit rules.
- **Error class:** A local navigation handler changes the destination or method of a native action.
- **Guard:** Tests cover inherited and explicit targets, document links, downloads and submit overrides. A browser test opens a real window and then follows the same link locally.
