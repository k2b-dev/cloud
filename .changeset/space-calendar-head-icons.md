---
"@k2b/ui": minor
"@k2b/cloud-product": minor
---

The calendar of a Space starts at the top of the page. The filter and the colors are two icons in its head, left of "Today". They open the same choices as before, and their names say how many filters are set and what colors the entries. A line stands above the calendar only while a filter is set or tasks are overdue. On a phone, too, it shows each filter and the number of entries. When a page stays open over midnight, the calendar now knows within a minute which tasks have become overdue.

`FilterBar` in `@k2b/ui/v2` has a new form, `statements="only"`. It shows only the filters that are set, for a page that offers its filters elsewhere. Its `onOpenChange` says when one of them is being changed. `choiceWords` names the chosen values in the same words, such as "Open, Paid or 3 more", for the menu of such a page.

When you tick an entry in a submenu of a `Menu`, the entry keeps the focus, so the arrow keys go on from there. An entry with a submenu keeps its name readable: a long value beside it is cut first.
