### A split Send in the composer's foot drew its chevron as a small grey tool

- **What happened:** A Send `SplitButton` in the `Composer` foot showed its chevron shorter than Send and with grey ink instead of Send's white, so the two halves did not read as one button.
- **Root cause:** The foot sizes its tools with `.k2-composer-foot .k2-btn[data-icon-only]`. That rule took every symbol-only button in the foot, also the chevron of a split button in the actions.
- **Error class:** A shared slot assumes its usual child: a slot rule written for its usual children also matches a new kind of child.
- **Guard:** Test: `composer-fill.browser.test.ts` puts a split Send in the foot and checks that both halves have one height and one ink. Without the fix, the test fails.
