---
"@k2b/ui": patch
"@k2b/editor": patch
"@k2b/cloud": patch
"@k2b/cloud-product": patch
---

A small change on a page no longer makes the browser compute the styles of the whole page again. Rules for divided lists, dialog sections, the month of the calendar, the Markdown preview, forms in answers and the phone shell (`MobileShell`) made every element that came or went do that, and the typography classes did it for every class that changed, in every application. These rules now look only at their own place. One limit is left: in a list whose rows have a `+` rule of their own, such as `.row + .row`, a row that comes or goes still styles that list again, because the typography rules for what follows a heading or an `<hr>` count there. `k2b-divided`, `k2b-divided-inline`, `k2b-panel-dialog__section` and `not-prose` keep their names, their markup and their look. One case looks different: inside `.prose`, a custom element of your own that comes directly after a heading or an `<hr>` and has a top margin now keeps that margin, because the rule names only the standard tags, `solid-island` and `solid-client`. If you want no gap there, set `margin-top: 0` on that element.
