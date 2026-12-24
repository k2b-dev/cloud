### A page's drop target lost files to an editor inside it

- **What happened:** In the Notebooks v2 change (#5485), files dropped straight onto the note's editor were no longer uploaded. CodeMirror read a text file into the note and dropped a binary file without a word.
- **Root cause:** The v2 `FileDropTarget` heard drops only on their way up at the document, and took a drop whose default was prevented for one a `FileDrop` had taken. CodeMirror handles the drop first and prevents its default, so the page's target took nothing. The v1 target heard drops on their way down and never had this gap.
- **Error class:** A page-wide handler that relies on hearing an event after the elements inside its place, and reads `defaultPrevented` as a sign from one particular handler.
- **Guard:** Test: `file-drop.browser.test.ts` drops files on an editor inside the page that reads drops itself, and expects the page's target to take them; with no target on, the editor gets them. A drop on a `FileDrop` in a shadow root stays the `FileDrop`'s: the target reads the drop's composed path, since at the document only the shadow host shows.
