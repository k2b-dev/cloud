### Disambiguate repeated labels in inherited membership explanations

- **What happened:** Two direct groups with the same label appeared twice under one inherited membership with no way to tell them apart. German rendering also changed label and identifier casing.
- **Root cause:** The person record projected group labels into `via` strings without checking collisions in each inherited group's list, and Core treated those display strings as legacy identifiers to capitalize.
- **Error class:** Ambiguous display projection and repeated formatting of final display text.
- **Guard:** The person-record integration test checks identifiers beside colliding labels, no hint for a unique label in another list, stable ordering, deduplicated paths and one SQL statement. The people directory render test checks that German HTML preserves exact labels and identifiers.
