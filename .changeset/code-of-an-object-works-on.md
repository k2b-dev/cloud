---
"@k2b/cloud": minor
"@k2b/cloud-product": minor
---

An activation of Code that waits checks the person who started it again before it switches anything on: the sign-in, the account, Manage at the owner and the access to the Code. If one of them is gone, nothing is switched on, the state says why in English or German, and whoever may activate the Code can start it again. If it needs an answer from an application that is only restarting, about the owner or about a place whose events start the Code, it waits instead of failing. A clear no stops it, also while another application does not answer. While it waits, the dialog says that switching on takes longer than usual. Core finds the account of a Code by the reference that the Code holds, no longer by its technical name.

`getCapabilityCatalogApp()` also returns `absent: true` when the application or its capabilities are not registered, for example while it restarts. Without it, `data: null` means that the person may not use the application.
