### The UI sidebar opened a second navigation tree inside a topic

- **What happened:** Selecting a topic could leave a different topic expanded. Some topics looked more prominent than their parent, and Charts appeared inside Components.
- **Root cause:** The UI and app collections built their own navigation after Fibel chose the current page.
- **Error class:** A second navigation tree duplicates route state.
- **Guard:** Tests follow the same sidebar links across Markdown, API, and custom pages. They check the active branch without JavaScript, the hierarchy of headings, and the guide line under each app icon. A Hono fixture checks the same shell and public paths under a prefix.
