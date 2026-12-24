### Field labels stood above their values

- **What happened:** On the record page of Grids a field's label stood 3 px above its value, 7 px on the phone and beside a referenced record.
- **Root cause:** Label and value each had a fixed padding. The value is a control whose height depends on its kind and on the device, so one padding cannot centre a label beside all of them.
- **Error class:** Two texts of one row are placed by separate fixed distances instead of by their shared baseline.
- **Guard:** The rows align their first baselines, and `record.browser.test.ts` measures every label of a record against the first line of its value at 1440 and 390 px.
