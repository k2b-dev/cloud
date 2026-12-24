### A local stylesheet triggered a false warning in the file preview

- **What happened:** Reopening a Markdown file showed the text but warned developers that the viewer lacked its stylesheet.
- **Root cause:** The viewer checked the page body before the dialog could inherit styles from its own container.
- **Error class:** A diagnostic runs before the component can read its surroundings.
- **Guard:** `lightbox.browser.test.ts` reopens a file inside a local `.k2b-ui` container and checks that only removing the scope produces a warning and hides the text.
