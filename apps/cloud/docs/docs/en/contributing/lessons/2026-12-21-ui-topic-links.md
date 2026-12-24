### The documentation check rejected links to published UI topics

- **What happened:** A migration guide linked to the UI topic for records. The link opened the right page, but the documentation check rejected it.
- **Root cause:** The check knew only the original UI catalog. A topic also renders some Markdown headings as navigation, labels or notes without a fragment ID.
- **Error class:** A link checker uses an incomplete route index or treats every source heading as a link target.
- **Guard:** `documentation-rules.test.ts` checks links through the topic index and the same section parser the pages use. It covers real headings, a missing page, a missing heading and labels without IDs.
