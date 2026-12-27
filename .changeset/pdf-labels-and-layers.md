---
"@k2b/stdlib": patch
"@k2b/cloud-product": patch
---

Turning pages of a PDF or changing their order no longer removes the page labels of the whole file when one of them has a wrong number. A value that no label can have is left out and reported. Pages with layers also stay visible in every viewer when the file has no list of these layers.
