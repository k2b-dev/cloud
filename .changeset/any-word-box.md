---
"@k2b/ui": minor
"@k2b/editor": minor
"@k2b/cloud": minor
"@k2b/cloud-product": minor
---

`> [!recipe] Pancakes` is a box now, whatever the word is, as on GitHub and in Obsidian. This also means that a quote that starts with `> [!NOTE]` shows as a box in every application that shows Markdown: Notebooks, Spaces, Chat, Mail, the Assistant, announcements, and your own applications. `note`, `info`, `success`, `warning`, and `danger` look as they do today, `tip`, `important`, and `caution` have an icon and a color of their own, and every other word is gray with a bookmark and shows its name. The older form `:::note` stays readable and looks the same, and no stored text changes. Words that you quote or forward in Mail stay a quotation, also when they start with `[!word]`. For applications, `scanMarkdownInfoBlock()` returns the `word` of such a quote, `renderMarkdownInfoBlock()` takes it, and `findMarkdownInfoBlocks()` finds every box of a document.
