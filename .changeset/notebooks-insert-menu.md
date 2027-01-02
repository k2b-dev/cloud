---
"@k2b/cloud": patch
"@k2b/cloud-product": minor
"@k2b/editor": minor
"@k2b/ui": minor
---

**Notebooks:** the menu after `/` explains each entry in one sentence, groups the entries, and opens together with the key. New entries insert the contents of the note, a list of the notes below it, and a chart with example numbers. The languages of a code block are a second step, and typing a language finds it directly. **Insert (+)** in the bar shows the same entries. In the sidebar, **+** in a row creates a note below it and puts the caret into its title.

A `Menu` with `keepFocus` in `@k2b/ui/v2` can hold submenus: they open by a press, and the focus stays where it is.

`SlashMenu` and `slashMenu` accept a `group` for each action and entries with a second step (`SlashStep`). `@k2b/editor/markdown` exports `codeFenceLanguages`. One undo takes back what an entry did together with the typed `/name`.

`groupUndo` of a shared text keeps no empty undo step when the joined changes leave nothing behind.
