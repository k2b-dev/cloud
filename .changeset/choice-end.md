---
"@k2b/ui": minor
---

In `@k2b/ui/v2`, an option of `Choice` can show what people compare. `end: { text, meta }` puts an amount and a quiet line at the end of the option. Where one option has no room for it, it stands below the words in every option. `meta` also takes `{ icon, strong, text }` for something people should notice, such as another address, and now shows in a column of points or boxes too, not only on `cards`. An option with one of the two is a `ChoiceDetailedOption`, and the types refuse it together with `inline`. `ChoiceOption` and `ChoiceProps` keep what they took.
