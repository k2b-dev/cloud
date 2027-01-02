---
"@k2b/ui": patch
"@k2b/editor": patch
"@k2b/stdlib": patch
"@k2b/ssr": patch
---

Scripts with these libraries start in Safari 15.4 and later. Before, one expression that Safari before 16.4 cannot read stopped the whole script, so buttons, menus and dialogs did nothing. Menus, dialogs, calendars and charts also no longer call what these versions lack. In `@k2b/ui`, three parts still need Safari 16.4 until the next change: the text editor, views that render Markdown, and the custom elements of `dist/elements.js`.
