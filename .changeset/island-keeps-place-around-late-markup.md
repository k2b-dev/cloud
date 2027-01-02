---
"@k2b/ssr": patch
---

When an island mounts, the page, the scroll areas around it and the areas with `data-scroll-preserve` inside it stay where the person scrolled them, also in Safari and when nothing has the focus. An island that draws part of its markup in an effect of its mount no longer scrolls the page to the focused element in that part.
