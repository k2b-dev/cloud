### A browser fixture still treated an available template as a mockup

- **What happened:** Inventory passed its branch checks but failed the merge queue when the template picker browser test arrived on main.
- **Root cause:** The browser fixture correctly replaced mockup inventory data with the real summary, while the test still expected the mockup counts and local refusal of the inventory identifier.
- **Error class:** A changing feature registry invalidates a hard-coded negative fixture.
- **Guard:** The picker browser test pins the real inventory counts and mocks an HTTP refusal for the available template, then verifies a successful retry with another template in Chromium and WebKit.
