### A Select in a Field without a label lost its name once it was opened

- **What happened:** The Grids rule editors put a `Select` with its own `label`
  into a `Field` that only carries an error. Before the first press the trigger
  was named by its `label`. After it was opened once, the behaviour layer took
  the trigger's place and the combobox had no accessible name. A browser test
  could no longer find the condition's field by its name.
- **Root cause:** The server trigger names itself with
  `aria-label={field?.label ? undefined : props.label}`. The live trigger in
  `select-live.tsx` used `field ? undefined : …`, so any surrounding `Field`
  dropped the control's own name, also one with no label to give.
  `SegmentedControl` had the same condition.
- **Error class:** Two copies of one labelling rule diverged: one asked whether
  a field exists, the other whether it has a label.
- **Guard:** Every v2 control now names itself unless its `Field` has a label
  (`field?.label ? undefined : props.label`). The browser test
  `packages/ui/src/v2/select-lazy.browser.test.ts` keeps a Select in a Field
  with only an error and checks its name, `aria-invalid` and description before
  and after its behaviour takes over.
