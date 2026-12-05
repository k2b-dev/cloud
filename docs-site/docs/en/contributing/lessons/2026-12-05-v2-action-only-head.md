### A head row held only a "+" above the list's title row

- **What happened:** Admin screens such as Storage drew a head row with a lone "+" over the list, and the list's title row ("5 Buckets") stood below it, so the page lost a row of height and its top left stayed empty; on the phone the row stayed beside the floating button.
- **Root cause:** The screens passed a `Bar` with only `end` to `Workspace head`, where nothing joins it, instead of to the list pane's `head`, where the status row shares its row.
- **Error class:** A head row that carries only actions.
- **Guard:** `measureV2Layout` reports a head bar without a start and without a toolbar in its row whose end shows a control, which every v2 layout test runs; the frame topic and the `k2b-ui` skill state the rule.
