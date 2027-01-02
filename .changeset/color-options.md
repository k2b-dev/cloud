---
"@k2b/ui": minor
---

In `@k2b/ui/v2`, `ColorInput` has new options. Without them it returns the same values as before.

- `opacity`: the picker sets the opacity too. Below 100 %, the value is `#rrggbbaa`.
- `gradient` and `onGradientChange`: the color may be a gradient of two colors with a direction (`ColorGradient`, `{ to, angle }`). `value` stays the first color.
- `button="dot"` or `button="ring"`: the color as one round button. A short word can stand beside it as its content.
- `boxTones(color, gradient)` is new. It returns the background and the title color of a box in a chosen color, for light and dark pages, with a contrast of at least 4.5 to 1.
