### Independent launcher actions need independent deadlines

- **What happened:** A German app-launcher browser case exhausted its five-second deadline in WebKit on an unrelated CSS change, followed by a closed-page error during the Escape key press.
- **Root cause:** Launcher cases combined independent actions under one default test deadline: modified keyboard navigation, modified clicks and normal navigation shared one case; public visibility, fuzzy search and dismissal shared another. An unchanged WebKit run measured 4,465 ms for the combined navigation case, leaving little margin under five seconds.
- **Error class:** Independent browser scenarios consume one shared test deadline.
- **Guard:** Each navigation method, public visibility, fuzzy search and Escape dismissal is now a separate test in each locale, with its own unchanged five-second deadline. Every existing assertion remains, including localized labels, aliases, icons, new-tab selection, public visibility and resource-request exclusion. The split bounds each scenario's cumulative work; it does not prevent an individual browser action from stalling.
