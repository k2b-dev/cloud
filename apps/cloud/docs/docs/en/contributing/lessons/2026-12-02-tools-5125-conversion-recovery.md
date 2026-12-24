### A failed conversion keeps a visible way to choose the next document

- **What happened:** After the first document conversion failed, the desktop main pane showed an error and an otherwise empty area. Choosing another document required discovering the sidebar icon. PDF creation also repeated its failure heading in two places.
- **Root cause:** The document view hid its empty state on failure without adding an action to the error strip. The PDF view used the same error heading for both its Notice and its preview head.
- **Error class:** A failure state removes its local recovery action or repeats feedback across surfaces.
- **Guard:** The Tools browser tests fail a first conversion at desktop and phone widths, choose another document from the desktop error strip or the phone's single floating action, verify successful recovery, and require the PDF failure heading exactly once.
