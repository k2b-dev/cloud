### An app's search stood as an entry of its sidebar's list

- **What happened:** Accounts, Spaces and Tools put their search as the first entry of the sidebar's list, and the Files v2 sidebar had none (#5191). Where the sidebar is a drawer or a rail, only the `Nav`'s `primary` and `actions` stay in reach, so the search was out of reach there, and the sidebars looked different from app to app.
- **Root cause:** When these sidebars were built, the v2 `Nav` had no place for a symbol beside its main action (#4725), so the search went into the list as a stand-in. Once `Nav` `actions` existed, nobody moved the entries over.
- **Error class:** A stand-in for a missing slot in a shared primitive outlives the slot's arrival.
- **Guard:** Tests: `overview.browser.test.ts` and `SpacesOverview.render.test.tsx` (Spaces), `tools-v2.browser.test.ts`, `users-screen.browser.test.ts` (Accounts) and `FilesStart.browser.test.ts` expect the app's search as one button in the `Nav`'s title row and as no entry of its list.
