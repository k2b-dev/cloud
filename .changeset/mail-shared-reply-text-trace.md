---
"@k2b/cloud": patch
"@k2b/cloud-product": patch
---

Mail: a new reply no longer disappears when you leave its conversation during its first save. When you come back, Mail shows the reply, also when that save failed or the page was reloaded. If the reply already holds only a part of what you typed, a line above it offers the rest, and **Restore changes** does not repeat what is there unless someone changed that part.

Mail: when a shared draft is saved, the log now says where each change of its text came from: typing, undo, the page, a sync after a reconnect, or the server. A change that emptied the text stands out. The log holds lengths only, never the text. For applications, `createSharedTextProvider` has the new option `updateSource`.
