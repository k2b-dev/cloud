---
"@k2b/ui": minor
"@k2b/cloud-product": minor
---

Rows of settings stay where they are while you type, reset, save or see an error. Each row has three fixed places: its name and sentence, the previous or default value, and the control. In a narrow column the previous value takes the place of the sentence, and an error comes before both. A text that is too long for its place is cut and opens on focus. Pulse, Venue and the health check settings of Observability show the settings of each topic in one card. In a settings row, a text of several lines has three lines at least, such as the description of a notebook.

In `@k2b/ui/v2`, the new `SettingsCategory` shows one topic of settings: `title`, `summary`, an optional `warning`, and a card with its `Setting`s. `rare` folds settings that people need rarely; the fold says how many of them changed and opens when one has an error. `Setting` takes `default` for the value that applies when nobody sets one. In a `Setting`, all number fields have the same width, a unit given as plain text (`end="h"`) is read with the name, a text of several lines keeps its height, and a password never shows its previous value.
