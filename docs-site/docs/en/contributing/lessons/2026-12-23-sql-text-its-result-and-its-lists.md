### The SQL console lost typed text and showed a result for another query

- **What happened:** A saved query or a past run replaced typed SQL without a question. After an edit the result and its CSV looked like the answer to the new text. A search in a table with more than ten fields hid the later matches, and phones did not say that amounts are in cents.
- **Root cause:** The result carried no reference to the text it answers, the console compared the text with nothing before it replaced it, and the list cut its fields before it knew what the search had found.
- **Error class:** A view keeps showing an answer after the question beside it has changed.
- **Guard:** `sql.browser.test.ts` edits a query after its run and requires the mark on the result, opens a past run over unsaved text and requires the question, and finds a field through the search at 1440 and 390 px.
