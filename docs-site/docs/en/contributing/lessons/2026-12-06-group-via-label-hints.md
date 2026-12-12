### Disambiguate repeated labels in inherited membership explanations

- **What happened:** Two direct groups with the same displayed name appeared twice under one inherited membership with no way to tell them apart. Resolving hints in SQL also lost German capitalization for legacy groups and missed collisions caused by that capitalization.
- **Root cause:** The API projected group labels into `via` instead of retaining direct group names. Core could no longer resolve the direct groups' labels before locale-aware rendering. Raw label comparisons could not detect collisions between an explicit label and a formatted legacy identifier.
- **Error class:** Ambiguous display projection and premature loss of presentation metadata.
- **Guard:** The person-record integration and API/OpenAPI tests keep `via` as direct group names (`string[]`), with labels in the existing `groups` entries, stable ordering, deduplicated paths and one SQL statement. German and English directory render tests cover repeated labels, legacy/explicit collisions after formatting and hints scoped to one via list.
