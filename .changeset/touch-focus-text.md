---
"@k2b/ui": patch
"@k2b/cloud-product": patch
---

On a touch screen, an entry looks as before once you have tapped it. It no longer keeps the colour of a hovering mouse. The focus ring of a path stands whole. The name in the head of a detail can take focus, so a screen reader says what opened. Tabs in the status of a pane start on the text edge, with their words in the middle of the row. A text button or menu as a value of `Facts` stands on the line of its label, its row is as high as the others, and on a touch screen it takes a tap on 44 px. A notice shows its sign once. Long technical values break after signs such as `/` or `.` and not inside a word. Emoji in running text appear in colour.

For application tests: a long `mono` value of `Facts` holds `<wbr>` in its HTML. A test that turns tags into spaces must drop `<wbr>` first.
