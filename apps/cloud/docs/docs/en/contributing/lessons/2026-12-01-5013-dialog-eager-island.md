### Attaching a method can retain an unused overlay

- **What happened:** The v2 Workspace, Nav and Menu island exceeded its unchanged source-byte budget after native-popover confirmation support grew.
- **Root cause:** Assigning `Dialog.confirm` after declaring `Dialog` retained the dialog and confirm implementations even when an island imported only Menu.
- **Error class:** A public component method assignment prevents tree shaking of unused interaction code.
- **Guard:** The unchanged lean-island test in `v2-only.bundle.test.ts` measures the eager source closure; `island-bundles` checks production consumer budgets. Dialog now uses the existing pure `Object.assign` pattern so unused overlay code can be omitted.
