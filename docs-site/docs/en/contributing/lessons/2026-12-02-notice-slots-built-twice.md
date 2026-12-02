### A notice built its title and detail twice on the server

- **What happened:** `NoticeCard` built `title`, `meta` and `detail` twice during server rendering, and `NoticeRow` built its detail, its detail action and its actions up to three times. A component in such a slot ran its setup for each copy, and the thrown-away copies shifted the hydration keys.
- **Root cause:** A JSX prop is a getter, and every read builds it again. On the server a `Show` with a function child reads its condition twice; `NoticeRow` also read the slots to choose its form.
- **Error class:** A Solid component reads a JSX prop more than once, for example as a condition and as content.
- **Guard:** `surfaces.render.test.tsx` counts how often each slot of `NoticeCard` and `NoticeRow` is built on the server and expects one.
