### The floating action covered "Speichern"

- **What happened:** On the phone, a page with a floating main action and unsaved changes showed the floating button over the UnsavedBar's "Speichern": both stood 16 px above the bottom, the button a layer higher.
- **Root cause:** Each floating layer took its place on its own. The SelectionBar hides the floating action, but nothing stacked it above the UnsavedBar, and the layout check left the floating action out of its overlap rule, so the pair was never compared.
- **Error class:** Two floating layers of one page stand at the same place, and the one on top covers the other's controls.
- **On the way:** a first stack put a toast on a page without a floating action down to 16 px on the phone, where it covered a sheet's foot and its own "Rückgängig" target in two suites; the toast now stands at least at 72 px, as before.
- **Guard:** `fab-room.browser.test.ts` checks at 390 px that the floating action stands above the UnsavedBar, and that `measureV2Layout` reports the action when it stands on the bar; `measureV2Layout` now compares the floating action with an active SelectionBar and the UnsavedBar.
