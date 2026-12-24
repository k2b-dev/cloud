### Keep retention display reads and refused choices separate from writes

- **What happened:** Reading a table's period took a base-row lock before checking access and held it while waiting for storage. A refused period change left its attempted value selected, and its recovery text described rules or a page reload.
- **Root cause:** The display read reused the transactional store helper. The selector treated every save failure as an unknown outcome and reused generic rules messages.
  The accepted trade-off is that an unlocked read during a restore or schema change can briefly return 503 or 404; **Reload period** reads it again.
- **Error class:** A display read inherits write locks; optimistic controls retain a rejected value and offer unrelated recovery instructions.
- **Guard:** `retention.integration.test.ts` checks that an unauthorized HTTP read never opens storage, a paused storage read permits `FOR UPDATE NOWAIT`, and a period snapshot uses three statements without transaction or locking statements. `retention.browser.test.ts` covers resetting 403/409 choices and retaining the attempted choice after a lost response. `retention.render.test.tsx` and `rules-api.test.ts` pin retention-specific permission and reload guidance in German and English.
