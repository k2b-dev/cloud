### A Code's page links append the checked route path under the Code

- **What happened:** Core's page selection (`describeCodePages`) built each link with `codeOwnPath`, which resolves a link a Code's own page writes. A page whose checked path starts with `/code/` was read as an address instead of a page of that Code, so the selection threw or returned the wrong URL.
- **Root cause:** Two kinds of path shared one builder. A checked route path is always relative to its Code; a link inside a page may already carry the Code's prefix.
- **Error class:** A helper for one kind of input reused for another whose grammar overlaps.
- **Guard:** `describeCodePages` appends the checked route path under `/code/<id>` and leaves out a page whose path fails the route grammar, so the read never throws. `page-links.test.ts` covers `/code/import`, a path that repeats the Code's own prefix, an encoded Code ID and `/../x`.
