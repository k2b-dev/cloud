### Enter on a tag could trigger a page command

- **What happened:** Pressing the left arrow in an empty tag input moved focus to the previous tag. Enter could then run the page's default command.
- **Root cause:** The command dispatcher recognized the text box and native buttons. It missed tags that the toolbar focuses programmatically with a negative tab index.
- **Error class:** A global keyboard shortcut takes a keystroke from a focused control.
- **Guard:** `command-shortcuts.test.ts` sends Enter to a tag inside a toolbar and to the page. Only the page runs the command.
