### A Markdown field's paragraph with code wrapped elsewhere when the editor opened

- **What happened:** A `MarkdownField` reads its value as v2 Prose and swaps in the editor at the same place to edit. A paragraph with inline code changed its line breaks at that moment, and it could get one line more, because each code span became narrower.
- **Root cause:** Prose sets inline code in the mono face at the size of the text. The editor's own stylesheet (`text-editor.css`) writes it at 0.88 em with padding and a fill. `field.css` aligned the editor's paragraphs, lists, headings and quotes with Prose, but not its inline code.
- **Error class:** A read view and an edit view that swap in place are aligned element by element, and an element added to one side's type later keeps the other side's old metrics.
- **Guard:** `packages/editor/src/field.browser.test.ts` "inline code is as wide written as read" opens the editor on a paragraph with eight code spans and needs every span as wide as read and the paragraph as high, in Chromium and WebKit. It failed before the fix.
