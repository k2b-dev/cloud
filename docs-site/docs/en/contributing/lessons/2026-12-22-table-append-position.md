### Loading the next page also scrolled past it

- **What happened:** On a phone, reaching the end of 1,000 customers in Grids moved the list forward by 98 rows and fetched another page.
- **Root cause:** An inline table option was recreated when the results changed. The virtualizer reconnected to the same scroll area and restored a position while the rows were moving.
- **Error class:** A new configuration object restarts an unchanged browser subscription.
- **Guard:** The Grids table browser test checks the offset before and after each of ten page loads on desktop and phone. Table now tracks the boolean virtualization mode separately from its options.
