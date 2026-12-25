---
"@k2b/ui": patch
"@k2b/cloud-product": patch
---

In a form, a color field now ends at the same right edge as the fields above and below it. Before, it stopped at 320 px while the other fields were wider. A transparent color typed into it, such as `rgba(10, 20, 30, 0.4)`, now becomes the same color without transparency, because the picker cannot show or change transparency.
