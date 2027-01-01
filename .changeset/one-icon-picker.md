---
"@k2b/ui": minor
"@k2b/cloud-product": minor
---

People choose an icon in the same picker in every application. It suggests 338 icons, and German and English words find
them in both languages. The search also finds every other icon of the font by its English name, and "All icons" opens the
whole list in the same window. Notes use this picker beside their emojis, with the icons a person used last above the
suggestions. When a person replaces the symbol of a note, the note shows the new one at once.

`IconInput` accepts `recent`. `IconPicker` is the picker without a field, for a panel of an application's own.
`isIconName` from `@k2b/ui/icon-names` tells a server whether an icon exists, without a component or a style.

A double click or double tap on an `IconInput` or a `ColorInput` inside a `Popover` opens its picker, and the second press
no longer lands on what comes in its place.
