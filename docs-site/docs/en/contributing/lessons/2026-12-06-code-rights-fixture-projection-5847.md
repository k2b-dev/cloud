### Verify the consumers and registry form of a Code read-model change

- **What happened:** The Grids Code fixture showed Mail rights after the Rights tab began using Core's per-right projection. Its refused Grids operation fell through to the generic recovery notice instead of opening the base's access dialog. The combined Core manifest later lacked 47 bytes of its required registry reserve.
- **Root cause:** The fixture replaced targets, labels and the refused call but retained inherited Mail rights in `mayDo.rights`. The new history also published the same version shape repeatedly instead of sharing it under `$defs`.
- **Error class:** A shared read-model change is checked without all its consumers and its compiled registry form.
- **Guard:** `automations.render.test.tsx` checks the Grids rights and absence of the generic fallback; `automations.browser.test.ts` exercises access Save and accessibility in Chromium and WebKit. `code-read-model.test.ts` verifies shared history schemas preserve validation. `capability-manifest-size` enforces the unchanged registry reserve.
