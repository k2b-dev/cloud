### Generated SQL must fit the backing store

- **What happened:** A wide Grids v2 list schema worked in Memory but failed on rsql during creation. One 64-column list exceeded expression depth, a scaled variant exceeded 64 KiB of SQL, and multiple lists exceeded the 1 MiB request limit.
- **Root cause:** Validation bounded field counts but not the generated SQL or encoded request. List predicates formed a linear OR tree, and private preparation split only by statement count.
- **Error class:** A compiler accepts domain input whose generated program exceeds the target's resource limits.
- **Guard:** Shared Memory/rsql schema tests exercise 62 formula products, raw invalid list writes, typed creation/change/import refusals and requests whose Go JSON escaping exceeds 1 MiB. Boundary tests pin UTF-8 bytes, envelope size and 100 statements. Private preparation batches by bytes and count; published schema changes remain one checked transaction.
