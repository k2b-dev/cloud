### Route URLs come from one server projection that follows the page-link selection

- **What happened:** The Code overview's route URLs were derived in the browser, apart from the page links Core projects with `canDescribeCodePages`. Two sources for one kind of URL can disagree.
- **Root cause:** Only page links had an owner. Every other route URL was built where it was shown.
- **Error class:** Authorization copies: a second path decides what a viewer receives without the owner's rule.
- **Guard:** `canDescribeCodePages` lives in `@k2b/cloud/contracts` and Core re-exports it. The Code page loader projects `routeLinks` with it, from each checked Code-relative route path, and skips a route whose URL cannot be built; the overview uses only those URLs. `CodePage.render.test.tsx` loads the overview for each kind of viewer against a manifest with a page, a download, an input route and a route under `/code/…`. It fails when a viewer outside the selection receives any `/code/<id>` URL in the serialized payload, and when a route breaks the overview.
