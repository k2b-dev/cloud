### Two menu paths reloaded the whole page

- **What happened:** Selecting a workspace from the phone menu or following an action in a row's menu reloaded the document even when the destination used the same shell.
- **Root cause:** Both menus sent the user directly to a document after dismissal. A persistent sidebar row also kept the click handler's original ownership for early requests when its action changed.
- **Error class:** A second way to open the same link bypasses the common navigation path.
- **Guard:** `navigation.behavior.test.tsx` checks both menus after dismissal. `nav-prefetch.engine.test.ts` switches one link between a local action and a page, then checks the request count.
