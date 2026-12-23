### Icon buttons of older screens kept the browser's hint

- **What happened:** After the parts of `@k2b/ui/v2` got the shared tip, the icon buttons that older screens draw themselves still showed the browser's own hint, on the same page and next to the new tip.
- **Root cause:** The shared tip only knew controls that carry its attribute. The `icon-controls` check reads files that import `@k2b/ui/v2`, so nobody noticed the older ones.
- **Error class:** A shared behaviour that each caller has to ask for covers only the callers someone moved.
- **Guard:** The page's one tip takes over the `title` of every button or link without visible words. The tip's browser test covers a changed `title`, a hidden label, cut words and a control with a tip of its own.
