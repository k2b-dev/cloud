---
"@k2b/editor": patch
"@k2b/cloud-product": patch
---

A click into a text stays a click when somebody else changes the text at that moment. Before, a mouse that moved by one or two pixels with the button down could select everything between the pressed letter and the pointer, and the next letter replaced it. This applies to Notebooks, shared drafts in Mail and every other text editor. A host that mounts the `TextEditor` of `@k2b/ui` without `createEditor()` or `collab()` adds `steadyPress` from `@k2b/editor/collab`.
