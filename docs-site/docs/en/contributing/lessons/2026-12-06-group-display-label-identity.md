### A group display label collapsed into its identifier

- **What happened:** Creating a Core group as `Büro Leitung` stored and displayed the ASCII identifier `bro-leitung`, losing the person's text.
- **Root cause:** Both the dialog and administration API normalized the display input, and local creation used that result for both the stable name and the CN.
- **Error class:** A display label collapsed into its identifier.
- **Guard:** `admin-groups.test.ts` checks that the API passes mixed case, umlauts and spaces after NFC and whitespace normalization. Control and format characters are rejected at the API and service boundaries. `group-display-label.integration.test.ts` verifies persisted labels, normalized collisions, independent reads, directory and share labels, and administrator authorization. `Groups.shell.browser.test.ts` checks creation and reload in the real shell at 390 and 1440 px, and distinguishes matching labels with identifier metadata.
