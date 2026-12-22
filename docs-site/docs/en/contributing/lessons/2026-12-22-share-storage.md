### A storage failure hid the owner’s public links

- **What happened:** An owner could lose the list of public links when Files could not load storage. Removing the last storage opened an older view. A link to an unavailable folder still offered to open it.
- **Root cause:** The page treated storage discovery as a prerequisite for managing links. A fallback repeated the same lookup before listing the owner’s shares.
- **Error class:** A failure in a related resource hides an independently authorized action.
- **Guard:** The render tests check missing, unrelated, retired and unreachable storage. They require a visible link and revoke action without reading the file. Browser tests cancel and confirm revocation on a phone and a desktop and check the request.
