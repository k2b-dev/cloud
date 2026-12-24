### The Slash Menu Stayed Closed After a Typo

- **What happened:** Typing a command with no matches closed the list. Deleting the typo back to the slash left it closed.
- **Root cause:** CodeMirror starts a new query on input. After the last match disappears, Backspace has no active query to update. On a short note, WebKit could also clip a correctly positioned menu at the last line.
- **Error class:** A valid trigger can return through deletion as well as insertion.
- **Guard:** The shared editor checks the trigger again after Backspace. The notebook browser test in `shared-text-editor.browser.test.ts` types a miss, deletes it, finds the table command and opens tag suggestions in the same editor. It checks the pointer target near the bottom of the menu because a clipped menu still reports its full height.
