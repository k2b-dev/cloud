### Exercise a template through hosting

- **What happened:** Template acceptance covered direct handler execution before the hosted browser path was tested.
- **Root cause:** A handler result is only one part of a hosted page response.
- **Error class:** A partial integration seam cannot verify the complete visitor experience.
- **Guard:** Native template acceptance opens the checked project through Code hosting with a separate visitor and asserts the resulting status and personal rows.
