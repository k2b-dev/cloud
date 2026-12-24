# Component examples

One file per component. The live preview, the options, the variant tiles, the code, the Markdown for agents and the
tests all come from it. There is nothing else to keep in step.

## Add a component

1. Create `<slug>.tsx`. The slug is the part's heading in `topics/*.md` in kebab case: `TileButton` → `tile-button`,
   `Dialog.confirm` → `dialog-confirm`. Charts use `chart-<kind>`.
2. Run `bun apps/cloud/docs/src/ui/showcase/components/generate.ts` from the repository root. It writes `index.ts`.
3. Look at `/en/ui/stage/<slug>` and at the component's page, wide and at 390 px.

`showcase.ts` documents every setting. `button.tsx` is the smallest complete file, `menu.tsx` keeps state, `dialog.tsx`
opens something, `table.tsx` fills a pane, `chart-line.tsx` shows data states.

## Choose options and variants

- Offer what a reader wants to try: text, look, state. Leave out callbacks, ids and `class`. Three to eight options.
- Name an option like the prop it sets. Its values and its help text then come from the types.
- Four to eight variants. The first is the usual case. Then the looks, then the states: busy, disabled, invalid, empty,
  loading, failed, where the component has them.
- Every variant must look different as a small tile. Two that look the same are one variant.
- `defaults` lists what the component does without the prop, so the code leaves it out.
- In an example with a `Failed` variant, pass the second argument of `example: (p, retry) => …` to `onRetry`.
  The preview resets the options set by that variant and keeps the reader's other choices. The copyable code
  takes the retry callback from the application.

## Write the example

- Show one real, small use in English: invoices, projects, people, files. Use invented names and `example.org`.
  Dates and amounts read as in `en-GB`.
- Use only public imports from `@k2b/ui/v2`. The code people see is the code in this file.
- Keep state in the component with `createSignal`, so clicking, typing and choosing really work.
- No `class`, `style` or wrapper just for the page. Choose `place` and `height` instead.
- Nothing may jump when an option changes.

The code is a template with the options left open. An option may therefore only appear:

- as a value: `variant={p.variant}`, `{p.text}`;
- as a condition: `p.busy ? … : …`, `p.menu && …`, `!p.head`;
- compared or subtracted: `p.count > 3`, `list.slice(0, -p.months)`.

Anything else, such as `p.text.length` or a template string with an option, stops the build and names the place.
Move the calculation into a helper that takes the result, or offer named choices.

## Write the text

`lead` is one sentence: what the component does for the person using the app. The topic's Markdown says when to use
it, what to use instead, and what a developer has to know. It never repeats what the example or the props table shows.

## Check

- `bun run check` fails when a component has no file here or `index.ts` is out of date.
- `showcase/examples.browser.test.ts` and `control-examples.browser.test.ts` open every variant wide and on a phone. The
  first also compiles the code of all variants.
