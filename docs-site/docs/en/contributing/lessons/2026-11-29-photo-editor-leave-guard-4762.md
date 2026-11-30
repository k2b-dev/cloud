### Another tool's link discarded the open photos without asking

- **What happened:** With photos open in the photo editor, a click on another tool in the Tools sidebar swapped the page and discarded the photos and their edits. Only a reload or a closed tab asked first (#4762).
- **Root cause:** The editor guarded its unsaved photos with a raw `beforeunload` listener. Tools pages swap on a link click (`pageSwap: true`), and a page swap fires no `beforeunload`, so the guard never saw that navigation.
- **Error class:** Unsaved state on a soft-navigation page guarded only against a document unload.
- **Guard:** The editor registers its open photos with `protectUnsavedInput` from `@k2b/ssr/nav`, which asks before a page swap and before a document unload alike. `page-swap.browser.test.ts` opens a photo, clicks another tool, expects the question, keeps the photo on cancel and leaves on confirm.
