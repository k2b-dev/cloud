### Reading text stuck to the line of a pane's head

- **What happened:** A v2 page of Markdown (Tools: a document turned to Markdown) put `Prose` as the first part of a pane under its head; its heading stood about 1 px under the head's line. An app could not add room: a wrapper is forbidden by `v2-app-layout-css`, and a `Section` would draw a line at its end.
- **Root cause:** `Prose` carries only an inline edge; a section brings its own top room through its head, but a flow primitive that opens a column had none.
- **Error class:** A flow primitive that can open a column without the top room the column's edge gives every other first part.
- **Guard:** `prose-edges.browser.test.ts` pins the edge (20 px, 16 px on the phone) between a pane's head and its first reading text, and that reading text in a dialog stands on the title's edge.
