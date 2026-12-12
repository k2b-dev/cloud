### Check responsive forms with an actual draft

- **What happened:** The tablet regression checked a hidden save bar with a pristine form, so it did not prove that an edit survives hiding the editor.
- **Root cause:** The test started at tablet width without making a desktop edit first.
- **Error class:** A state-preservation regression uses a baseline without the state it must preserve.
- **Guard:** The configuration browser test edits a field on desktop, resizes to 900 px, returns to desktop and checks both the retained field value and the visible save bar.
