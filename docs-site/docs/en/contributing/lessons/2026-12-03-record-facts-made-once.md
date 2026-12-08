### A record's head with a link among its facts did not hydrate

- **What happened:** A server page with a `RecordHead` whose fact held JSX as its value, such as the contract's link in the `record-scroll` recipe, threw a hydration mismatch in a pane whose head scrolls away, and the page did not come alive.
- **Root cause:** `RecordBlock` passed `props.facts` on to the head and to its line, which read it three times. A prop is a getter: each read made the array anew, and with it the link's component, so the server took hydration keys for copies it never wrote.
- **Error class:** Repeated JSX slot construction.
- **Guard:** `RecordBlock` reads the facts once (`createMemo`) and hands the head and the line the same array. `head-scrolls.browser.test.ts` hydrates the recipe's server page at 390 px in Chromium and WebKit and failed without the change. The `repeated-jsx-slot-reads` rule does not see this case, because the prop is an array of objects whose `value` is JSX, not a `JSX.Element` itself.
