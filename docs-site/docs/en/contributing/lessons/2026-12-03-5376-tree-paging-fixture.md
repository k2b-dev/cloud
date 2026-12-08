### A paging geometry check does not need thousands of server rows

- **What happened:** The offscreen tree paging test in #5376 took 4.9 seconds
  of its five-second budget in WebKit on unchanged main.
- **Root cause:** Its server-rendered, expanded branch had 5,000 children.
  A measured run spent 4.5 seconds reaching the hydrated page, before the
  scroll and assertions. The test only needed a branch tail above the
  viewport while later root siblings remained visible.
- **Error class:** A fixture's unrelated rendering cost consumes a functional
  test's deadline.
- **Guard:** Keep 100 children, enough to place the branch tail outside the
  viewport both before and after scrolling past it. Assert that Entry 6030
  is visible, no child page is requested, and its box stays fixed through
  another settle. The paging depth, five-second deadline and production
  implementation stay unchanged.
