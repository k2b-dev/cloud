---
"@k2b/cloud": patch
"@k2b/cloud-product": patch
---

Mail: when you leave a conversation during the first save of a new reply and come back before that save ends, Mail waits for it and shows the reply. Before, the reply box stayed closed, as if you had never written it.

Mail: when a shared draft is saved, the log now says where each change of its text came from: typing, undo, the page, a sync after a reconnect, or the server. A change that emptied the text stands out. The log holds lengths only, never the text. For applications, `createSharedTextProvider` has the new option `updateSource`.
