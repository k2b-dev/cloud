---
"@k2b/cloud": minor
"@k2b/cloud-product": minor
---

A Grids base can have service accounts of its own. People who manage the base create them in its settings under **Access → Service accounts**, each with a name, a picture, a level, and an API key. The Code of the base stands in the same list. An account works on when the person who created it leaves. It can read or change other bases that somebody shares with it, and it manages only its own base. On the command line, use `cld service-accounts` with `grids.base <base-id>`.

- **Deleting a base:** While the base is in the trash, its accounts do not reach it. They work again after a restore. When the base is deleted permanently, they end with their API keys, and the question before it says so. A template or an import brings no accounts.
- **Refused access:** If Grids refuses to share a base with somebody, the access dialog now says why, in English and German.
- **Who has access:** The list in the settings marks an entry that gives no access at the moment. It also names the service accounts of other objects that somebody shared the base with; before, it left them out.
- **Requests at the same moment:** Changes of a base that block each other now answer `409` in place of `500`. Try again then.

For applications: `AccessList` marks paused entries, and its new optional prop `objectAccounts` also lists service accounts of objects.
