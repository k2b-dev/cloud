### A failed model test keeps its draft and explains the failure

- **What happened:** Testing a model reloaded the page even when its provider request failed, discarding the unsaved draft without an explanation.
- **Root cause:** The model detail caught and discarded the request error before unconditionally reloading the page.
- **Error class:** A swallowed transport failure is treated as a successful user action.
- **Guard:** `AiReview.browser.test.ts` refuses the model test and checks that the detail shows the failure and preserves the draft. The `v2-data-pattern` check prevents new hand-made busy signals beside raw transports.
