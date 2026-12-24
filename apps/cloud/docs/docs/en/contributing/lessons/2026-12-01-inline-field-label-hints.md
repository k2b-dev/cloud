### Inline labels need separate hint text

- **What happened:** The merge queue rejected a field overflow fix after the label API gained inline JSX for required marks.
- **Root cause:** The label was also passed directly to the string-only title attribute. The independently valid changes conflicted at the declaration build.
- **Error class:** A rendered-content API is reused where an attribute requires plain text.
- **Guard:** Field accepts explicit `labelText` for JSX title hints and derives hints automatically only from string labels. Native labels and `aria-labelledby` retain the rendered accessible name. The field overflow browser fixture checks both label kinds before and after mounting in Chromium and WebKit; server-markup coverage checks plain hints and label associations. The UI typecheck includes the fixture; the declaration build checks the public prop and attribute types.
