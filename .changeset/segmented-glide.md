---
"@k2b/ui": minor
"@k2b/cloud-product": minor
---

The white field of a switch such as "Day | Week | Month" now glides to the new choice instead of jumping there. This holds for `SegmentedControl` of `@k2b/ui` and `@k2b/ui/v2` and for every place drawn like it. A control an application draws itself from the `--k2-seg-*` tokens does the same with `ref={segmentedGlide}` from `@k2b/ui/v2`. With reduced motion the field stands at the new value at once.
