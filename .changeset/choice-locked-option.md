---
"@k2b/ui": minor
---

In `@k2b/ui/v2`, one option of `Choice` can be locked and say why. `unavailable: "Created outside the application."` dims the option and shows the reason under its words. Nobody can choose it by pointer, touch, or keyboard, and the other options stay open. If the chosen option gets locked, it stays chosen and `onChange` is not called, but a form does not send it. An option with a reason is a `ChoiceDetailedOption`, and the types refuse it together with `inline`. A choice without a locked option behaves as before.
