### Clearing an error hid the hint in the verification code example

- **What happened:** The example accepted all six digits but showed no feedback. Its input pointed to a missing description.
- **Root cause:** The field treated an empty error string as a cleared error for validation and accessibility. It still chose that string over the hint when rendering the message.
- **Error class:** A field uses different tests to decide whether to render a message and whether to reference it.
- **Guard:** The server markup test checks the description and its target. The showcase browser test enters six digits and deletes one to check both hints.
