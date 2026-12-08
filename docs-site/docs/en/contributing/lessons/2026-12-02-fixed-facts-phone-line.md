### The values of a fixed label column stood above their labels on the phone

- **What happened:** `Facts fixedLabels` keeps label and value side by side on the phone, but each value stood 6 px above its label.
- **Root cause:** On the phone the plain `Facts` puts the label over the value and drops the padding between them. `fixedLabels` restored the two columns, not the padding, so the two parts of a line had different paddings.
- **Error class:** A variant that undoes a layout on the phone without undoing the spacing that belongs to it.
- **Guard:** `facts-fixed.browser.test.ts` compares the first line of every label and its value at 1440, 1024 and 390 px.
