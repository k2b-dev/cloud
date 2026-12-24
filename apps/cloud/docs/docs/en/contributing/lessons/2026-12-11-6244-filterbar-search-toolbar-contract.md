### Reject combinations with conflicting phone layouts

- **What happened:** Combining a search-led FilterBar with the compact toolbar variant hid the host's end controls on phones.
- **Root cause:** The public props allowed both layouts, but the search layout hides the tail that holds the toolbar's view controls.
- **Error class:** A public component type permits incompatible responsive compositions.
- **Guard:** A DOM typecheck fixture rejects search with the toolbar variant and accepts standalone search bars and toolbars with end controls. All real callers use one layout at a time; the public guidance names that boundary.
