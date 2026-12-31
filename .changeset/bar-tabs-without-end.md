---
"@k2b/ui": patch
"@k2b/cloud-product": patch
---

Tabs in a page's head fold into "More" also when the head has nothing at its end. Before, on a window from 1024 px on, the tabs narrowed instead, and tabs before the open one could disappear without being in "More". This applies to a `Bar` whose start holds `Tabs` and that has no `end` and no filter bar. A button or an empty `end` added only to work around this can go.
