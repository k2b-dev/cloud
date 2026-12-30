---
"@k2b/ui": patch
"@k2b/cloud-product": patch
---

A `FilterBar` with `statements="below"` keeps its quick filter in the search line below 768 px, such as on a phone or in
a list beside an open record. Before, only a grouping button stayed. The search field gets shorter first, then the words
of the quick filter are cut with "…". On a touchscreen it is 44 px high.
