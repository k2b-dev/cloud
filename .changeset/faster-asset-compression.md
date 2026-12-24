---
"@k2b/cloud": patch
---

The production build of an application compresses its static files on all cores at once. On four cores, an application with many islands builds in less than half the time. The files stay the same.
