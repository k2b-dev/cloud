### A code field keeps its face under a host's universal font rule

- **What happened:** In the Grids v2 SQL console, the query, its line numbers and its coloured words showed in the sans face instead of the mono face of `CodeField`.
- **Root cause:** `CodeField` set its mono face on its outer box only. Cloud's global stylesheet gives every element the sans face (`* { font-family }`), so the inner parts did not inherit the box's face. The library's own tests load no such host rule, so they passed.
- **Error class:** A part that sets its face on its outer box loses it inside a host that styles every element.
- **Guard:** `.k2-ui .k2-codefield *` inherits the field's face. A `CodeField` browser test adds a host rule `* { font-family: serif }` and checks that the box, the numbers, the drawing, a token and the text field keep the mono face, in Chromium and WebKit. The SQL console's browser test checks the same under Cloud's real stylesheet.
