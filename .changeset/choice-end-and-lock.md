---
"@k2b/ui": minor
---

In `@k2b/ui/v2`, an option of `Choice` can show what people compare, and one option can be locked with its reason. `end: { text, meta }` puts an amount and a quiet line at the end of the option. Where one option has no room for it, it stands below the words in every option. `unavailable: "Created outside the application."` locks the option and shows the reason under its words. `meta` also takes `{ icon, strong, text }` for something people should notice, such as another address, and now shows in a column of points or boxes too, not only on `cards`. If a chosen option gets locked, it stays chosen and `onChange` is not called, but a form does not send it. An option with one of the three is a `ChoiceDetailedOption`, and the types refuse it together with `inline`. `ChoiceOption` and `ChoiceProps` keep what they took. An option keeps the keyboard's focus when the options change their order.
