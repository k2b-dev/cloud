### Opening a Code run sent twenty requests even for a single call

- **What happened:** Gustav was slow to open the Code list and to switch between runs with few calls.
- **Root cause:** The list read each history twice and waited for the cards before requesting statistics. The detail page guessed twenty consecutive cursors and requested each separately, repeating authorization and payload reads.
- **Error class:** A page repeats independent reads or requests unused pages before it knows the continuation.
- **Guard:** `page.render.test.ts` checks one history read per Code. `CodePage.render.test.tsx` checks one request for five calls, concurrent reads on a direct link and continuation after a short page. Core's `data.integration.test.ts` checks that one and twenty calls cost the same number of SQL statements and that large pages respect the byte limit.
