---
"@k2b/cloud-product": patch
"@k2b/editor": patch
---

An edit of a named block in Notebooks with a block hash is now refused when somebody changed any line of the block,
also the first or last one, and `cld notebooks cat --block` prints the whole block. A hash of a table, list or
section that was read before the update is refused once; read the block again.
