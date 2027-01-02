---
"@k2b/cloud": minor
"@k2b/cloud-product": minor
---

You can add your own service accounts where you manage access: select the add field of the access dialog, and they stand there before you type. **New service account** creates one in the same window, with its robot and its key. It gets access only when you save, and the dialog says so if you leave without that. Spaces, Notebooks, Contacts, Grids, Mail, Pulse, Venue and the Skills of the Assistant offer it.

The list says whose account an entry belongs to, and when an entry is paused. **Add again** makes a paused entry of your own account count again. People who cannot manage access also see that an entry is paused. If Cloud refuses a change, the reason stands in its row, and the other changes are saved. As long as new or higher access is refused, nobody loses access. Your own service accounts get their access last, once every change that takes access away is saved, and nothing waits for them. So you can hand over **Manage** and remove yourself in one step. The accounts of objects are called "Service account" instead of "API key", and can have at most **Edit** at another object. To change the robot of an account no longer opens a second window.

For application authors: set `ownAccounts` on `openAccessDialog()`, `AccessEditor` or `createAccessEditor()` of `@k2b/cloud/access/v2` if your server passes `resourceAccess` and `requestedBy` to `createAccess()`. With `ownAccounts="only"`, the editor offers nothing else. `AccessMember` has `atRest` for an entry that gives no access now. `openAccessDialog()` now resolves `true` as soon as something was saved, also when the person then discards the rest.
