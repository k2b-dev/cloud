### Copy admission must use durable outcomes and combined storage

- **What happened:** Copy recovery and admission needed a shared completion contract. Retained copies also needed a combined byte budget, and one storage refusal appeared as a concurrent field edit.
- **Root cause:** Placement and physical storage have separate lifecycles, and per-file limits do not define a combined budget.
- **Error class:** A local index or limit substitutes for the authoritative state of a multi-step operation.
- **Guard:** Use durable outcomes for admission and authoritative namespace absence for recovery. Check combined retained bytes before creating and publishing copies. Tests exercise delayed completion, placement cleanup failure, the real combined quota, and localized client refusals. A committed start claim preserves non-execution evidence through cancellation without clearing a newer attempt. Restore refusals distinguish permanent, pending and unknown destruction. Startup DDL uses catalog-aware helpers; certification covers retained-history cleanup and restore behavior.
