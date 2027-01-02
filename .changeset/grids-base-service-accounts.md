---
"@k2b/cloud": minor
"@k2b/cloud-product": minor
---

A Grids base can have service accounts of its own. A person who manages the base creates them in its settings under **Access → Service accounts**, each with a name, a picture, and a level, and usually with an API key. The Code of the base stands in the same list. An account works on when the person who created it leaves. It can read or change other bases that somebody shares with it, and it manages only its own base. On the command line, use `cld service-accounts` with `grids.base <base-id>`; `add --no-key` creates an account without a key. A personal API key of a person with Manage can do that too, and can list and change the accounts, but it cannot create a key or delete an account.

- **Deleting a base:** While the base is in the trash, its accounts do not reach it. They work again after a restore. When the base is deleted permanently, they end with their API keys, and the question before it says so.
- **Templates and imports:** They bring no account of another base. Code from a template gets a new account at the new base.
- **Refused access:** If Grids refuses to share a base with somebody, the access dialog now says why, in English and German. It also says that somebody has to keep **Manage** when a change would take it from the last one.
- **Who has access:** The list in the settings marks an entry that gives no access at the moment. It also names the service accounts of other objects that somebody shared the base with; before, it left them out.
- **Requests at the same moment:** If changes of a base block each other and nothing was saved, one of them now answers `409` in place of `500`. Try again then. If a part of the change may be saved already, the answer stays `500`. A permanent deletion that has started answers `PURGE_PENDING`. Repeat the same request until the deletion is finished.
- **For applications:** `<ServiceAccounts>` takes `revision`. Pass a new value after something else on the page changed what the accounts may do. The section then reads them again, and an open dialog stays.
