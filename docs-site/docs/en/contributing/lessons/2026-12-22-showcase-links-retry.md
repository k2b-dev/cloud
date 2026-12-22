### Follow a shared example through recovery

- **What happened:** An old password link showed a text field. Traffic links lost the selected chart options and a chart that failed stayed in its error state after a retry.
- **Root cause:** The new examples used different option names. The retry button had an empty callback in the example and in the code a reader could copy.
- **Error class:** A preview looks correct at rest but loses its selected state or cannot recover from a failure.
- **Guard:** `values.test.ts` checks saved links and generated retry handlers. `examples.browser.test.ts` follows a shared link, presses the retry button and checks the chart, address and code after a reload.
