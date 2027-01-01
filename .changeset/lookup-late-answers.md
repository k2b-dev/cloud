---
"@k2b/ui": patch
"@k2b/cloud-product": patch
---

A person who types a name quickly and presses Enter no longer gets an entry of the earlier search. While a `Combobox` or a `Lookup` still shows the matches for the earlier text, Enter chooses none of them and searches for the typed text at once, and the next Enter chooses, as in a `Select` with a search. A `Combobox` that accepts any text takes the typed text. After a choice in a `Combobox` the old suggestions are gone, and the arrow down searches for the chosen name. The same holds when the text goes back to its last value, or when the application sets another one while nobody types. In a `Lookup` the arrow down goes into the list as soon as the matches are there. A press on a row still chooses this row. Screen readers hear that the list is loading from the first letter on.
