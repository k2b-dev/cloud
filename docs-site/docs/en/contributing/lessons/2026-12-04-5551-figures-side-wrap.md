### A side figure's value ran out of its phone column

- **What happened:** In v2 `Figures`, a side figure with a state, a value of two words and a quiet way ("● 3 warten", "prüfen ›") ran 6 px out of its column when three side figures shared a 390 px phone row; at 320 px the longest values ran out further.
- **Root cause:** The figure's value line inherited `white-space: nowrap`, so the value could neither break between its words nor shrink; only the unit and the quiet way after it could wrap under it. The state's dot was an inline block before the words, so letting the words break would have let the dot stand alone on a line.
- **Error class:** A text that is kept to one line in an equal-width column on the phone, sized for its common values instead of its longest supported value.
- **Guard:** `figures-side-wrap.browser.test.ts` renders three side figures with the longest values a side figure takes at 320, 390 and 1440 px: every word stays inside its column, a state's dot keeps its 14 px room before the first word in the middle of the first line, and in a wide pane every value keeps one line.
