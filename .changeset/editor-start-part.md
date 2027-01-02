---
"@k2b/ui": patch
"@k2b/cloud-product": patch
---

A note, a mail and every other text editor load about 4 KB less code before you can write. The code behind the formats and lists of the text follows a moment later, as the one behind the table menus does. A format that you choose before it is there waits for it, runs once at the place where you chose it, and takes in what you typed there since. If that code cannot load, a message names the format that did not work, you can go on writing, and the next try loads it again. `textEditorCommands` in `@k2b/ui/text-editor` can therefore change the text a moment after the call.
