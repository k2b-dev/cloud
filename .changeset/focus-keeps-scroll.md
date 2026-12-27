---
"@k2b/ssr": patch
---

An island that starts while a person is already on the page gives the focus back to the same element without scrolling to
it. The page stays where the person reads, and so does every scroll area around that element, inside and around the
island, also when the island reads the scroll position or the size of the window while it draws. Before, a button or a
field that they had pressed or typed in jumped back into view.
