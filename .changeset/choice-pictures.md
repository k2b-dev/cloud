---
"@k2b/ui": minor
"@k2b/cloud-product": minor
---

An option of a `Choice` with `cards` and a `TileButton` can show a picture above its words, drawn from the new shapes in `Picture`. The cards stand beside each other when there is room and below each other on a phone. `Field.Swap` keeps the fields that depend on a choice in one place, so a dialog does not change its height. The hidden fields are not part of the form. `Field.Row` keeps two short fields side by side on a phone with `pair`. A `wide` dialog and the sheet on a phone keep a place of two lines for `status`, so no field moves when its words come or go. Cards without a symbol now keep the same distance to the edge as cards with one.
