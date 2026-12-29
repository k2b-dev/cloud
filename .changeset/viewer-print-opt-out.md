---
"@k2b/ui": minor
"@k2b/cloud-product": patch
---

An application can show a file in the viewer without a print command: set `print: false` on a `LightboxItem`. It only removes the command. A person who can see a file can still save or print it, so it does not replace a permission check.
