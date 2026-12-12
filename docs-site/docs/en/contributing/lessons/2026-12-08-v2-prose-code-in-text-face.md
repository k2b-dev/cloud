### Code in v2 reading text looked like the words around it

- **What happened:** In v2 `Prose`, inline code such as `retries` and a fenced JSON block were drawn in Onest, the text face. In Cloud, where every element gets the text face, nothing set code apart from the sentence around it.
- **Root cause:** The v2 stylesheet styled Prose's paragraphs, headings, lists, links and tables, but had no rule for `code` and `pre`. A browser's own monospace default lost to the host's `* { font-family }`. The rule was planned in a larger pull request that was closed unmerged.
- **Error class:** A primitive that renders Markdown leaves out an element the renderer emits, so the host's catch-all style decides how it looks.
- **Guard:** `packages/ui/src/v2/prose-code.browser.test.ts` renders Markdown with inline and block code under a host that gives every element its text face, and needs both in the mono token at the size of the text.
