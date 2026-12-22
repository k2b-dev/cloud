### Read chart data while the chart owns it

- **What happened:** Focusing a chart after retrying a failed preview created Solid computations that outlived the chart.
- **Root cause:** The focus handler checked the data again. A conditional JSX property can create a memo each time the chart reads it.
- **Error class:** A browser event creates reactive work outside a component.
- **Guard:** `examples.browser.test.ts` retries the line and Pareto examples, focuses each chart and checks for browser errors. The shared browser harness fails on unowned computations.
