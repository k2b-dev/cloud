---
"@k2b/cloud": minor
"@k2b/cloud-product": patch
"@k2b/ui": patch
---

The Assistant loads less code before a chat works: about 450 KB less on its page, 60 KB less in the panel and 30 KB less on the phone. A Code project, the settings and the list of Code load their code by themselves once the chat works. When you open one by its address, you see the same picture as before, and what you type and set in it before its code arrives stays. Applications can load a whole view the same way with `onDemandView` and `takeOverDrawing`. The server now draws the rows of `VirtualTableBody` with their keys, and a v2 switch shows its new position before the code of the page is there.
