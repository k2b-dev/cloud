### A new webhook reply stays reachable under a filter

- **What happened:** Sending a POST from a list filtered to GET opened a missing request. Before the first endpoint existed, the page also presented three explanations and two ways to start.
- **Root cause:** The detail only reads entries in the current result. The send action assumed the latest request was in it. The endpoint strip and the request list independently chose their empty states.
- **Error class:** A page chooses the next action without considering the current result.
- **Guard:** Browser tests open a new reply outside the filter and return to the original search. Other tests count the initial actions and check that editing a logged request preserves a separate draft, copies no headers, and sends nothing until confirmed.
