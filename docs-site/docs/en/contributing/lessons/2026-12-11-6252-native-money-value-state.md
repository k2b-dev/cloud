### Check native values after reset and validate the canonical amount

- **What happened:** An untouched client-rendered money field became blank after reset while still submitting its original amount. A required field accepted whitespace before blur and submitted an empty amount.
- **Root cause:** Reset changed only a reactive draft, whose unchanged text did not rewrite the native value. Native required validation inspected localized text rather than the parsed amount.
- **Error class:** A formatted control validates and resets a representation that differs from its submitted value.
- **Guard:** Browser tests compare visible text, validity and FormData after untouched and repeated resets in client-rendered and hydrated fields. They reject required whitespace before blur and cover prop changes, edits, blur, Enter, composition, paste and disabled toggles at the same seam.
