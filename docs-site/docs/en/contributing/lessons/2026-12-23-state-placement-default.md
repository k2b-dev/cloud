### The usual call of a shared state must stand where the design puts it

- **What happened:** Empty and failed places in the administration, Accounts and Contacts showed an icon in a box, a private grey line or a strip. After they moved to the shared state, many of them stood at the top of the phone screen instead of in the middle, and a comma could start the line after the action.
- **Root cause:** On the phone a pane is only as high as its content. Only a state with the `fill` option made its pane taller, and `Failed` had no such option. The action is a button, and a line may break beside a button.
- **Error class:** A placement that is right only when the caller knows an option.
- **Guard:** `packages/ui/src/v2/placeholders.browser.test.ts` measures `Empty` and `Failed` without the option in a split at three widths, and moves the column through all widths to find a comma that stands alone. The `state-motifs` repository check has no exception left for these apps.
