### The webhook tester drew all 100 requests before it knew its view

- **What happened:** The Tools webhook tester drew its longest list (100 requests) as 100 table rows in the server's
  page and again in the browser. WebKit spent about 5 ms of script, style and layout on each row, about 1 s before the
  screen could react; Chromium about 0.5 s.
- **Root cause:** The request table rendered every row with a plain `<For>`, and the virtual engine of `@k2b/ui`
  (`VirtualList`, `Table` with `virtual`, `VirtualTableBody`) also drew every row of its page until it was mounted, so
  even a virtual list paid for its whole first page on the server and in the island's first render.
- **Error class:** A list draws rows that are out of view: its first render costs as much as its page size, not as
  much as one screen.
- **Guard:** The virtual engine draws only a first view (`VIRTUAL_FIRST_VIEW_PX`) and one spacer before it knows its
  view, pinned by the server markup test of `VirtualTableBody`; the webhook tester's huge-list test asserts that only
  the rows in view are in the page, at 1440 and 390 px. `VirtualTableBody` scales rows not drawn yet by the drawn rows
  of the same estimate, so its 10,000-row test still reaches the end in one jump on the phone with only a first view
  measured.
