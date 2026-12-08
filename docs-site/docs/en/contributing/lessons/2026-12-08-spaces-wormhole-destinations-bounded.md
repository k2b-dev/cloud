### Wormhole destinations returned every Space and column at once

- **What happened:** The wormhole settings read every other Space the person administers, with all its columns, in one response, and the form listed them all in one select. The response grew with the destination set even when the person wanted one destination (#5130).
- **Root cause:** `listDestinations` read the full admin list (`spaces.list`) and every column of it. An earlier fix batched the column read, so the statement count stayed constant, but nothing bounded the payload.
- **Error class:** A picker whose read returns the full set of candidates, so a constant statement count still hides a payload that grows with the data.
- **Guard:** `listDestinations` reads one page (`limit`, 20 by default), a search (`q`) or one named Space (`space`), and the form's Space field is a closed `Combobox` that takes only a suggestion and asks the server. `wormholes.test.ts` checks the page, the search and the named Space, and pins with `sql-meter` that each read takes the same statements as the full page. `settings.browser.test.ts` finds a Space beyond the first ones and saves a wormhole to one of its statuses.
