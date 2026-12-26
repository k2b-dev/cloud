---
"@k2b/ui": minor
"@k2b/stdlib": minor
"@k2b/cloud": patch
"@k2b/cloud-product": minor
---

The whole top line of the search window on the Tools website is now the text field, as in the global search. The arrow keys move the marked tool, Enter opens it, and the found words are highlighted. The window shows tools with the words in their name first. On the website and in the Tools application, a search still finds a tool after a small typing mistake, and no longer lists tools that merely contain the typed letters somewhere.

For applications, `@k2b/ui/v2` offers this head as `SearchHead` and marks the results of such a field with `List results`. `fuzzySearch` in `@k2b/stdlib` searches things with a name and a text word by word.
