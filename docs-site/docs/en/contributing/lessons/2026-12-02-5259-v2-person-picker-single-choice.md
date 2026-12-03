### The v2 person picker offered everyone for any name and added people by moving the highlight

- **What happened:** In the v2 person picker, a search for a name nobody has still listed "Alle angemeldeten Personen",
  so one click added every signed-in person instead of saying that nobody matched. In its single mode, ArrowDown and
  Shift+ArrowDown in the results added the second person and closed the picker without Enter or Space; on an agent's
  directory access that shared the entry at once.
- **Root cause:** Two behaviours of the v1 picker were lost in the port to v2. `PrincipalPickerV2` showed every entry
  of `searchPrincipals`, without the v1 filter that lists the audiences only for no search or a matching name. And
  `Lookup` always ran its listbox with `multiple: true`, so a single pick inherited multi-select keys (Shift+Arrow
  extends the selection) and announced `aria-multiselectable="true"`; the picker took the first new value as the pick.
- **Error class:** A behaviour lost in a v1 → v2 port: the new component offers a mode by props (`single`) that its
  inner primitive does not support, and the old component's quiet rules (filters, keys) are not carried over.
- **Guard:** `Lookup single` is a real single choice (no box, a tick at the end, manual activation, no
  multi-select). Browser tests in `packages/core/src/pages/admin/ai/AiReview.browser.test.ts` fail without either fix:
  a name nobody has lists no option; moving or extending the highlight adds nobody and the list is not
  multi-selectable; Enter adds the highlighted person.
