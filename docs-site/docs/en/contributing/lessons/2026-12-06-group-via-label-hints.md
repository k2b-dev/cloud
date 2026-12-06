### Disambiguate repeated labels in inherited membership explanations

- **What happened:** Two direct groups with the same displayed name appeared twice under one inherited membership with no way to tell them apart. Resolving hints in SQL also lost German capitalization for legacy groups and missed collisions caused by that capitalization.
- **Root cause:** Projecting groups into strings discarded their label provenance before locale-aware rendering. Raw label comparisons could not detect collisions between an explicit label and a formatted legacy identifier.
- **Error class:** Ambiguous display projection and premature loss of presentation metadata.
- **Guard:** The person-record integration test checks structured via entries, stable ordering, deduplicated paths and one SQL statement. API and OpenAPI tests retain identifiers and labels. German and English directory render tests cover repeated labels, legacy/explicit collisions after formatting and hints scoped to one via list.
