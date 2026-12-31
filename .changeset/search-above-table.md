---
"@k2b/ui": minor
---

In `@k2b/ui/v2`, the search and the filters of a list stand directly above its table. While they are empty they scroll away with the rows. With a word or a filter in them, or while somebody uses them, they stay in view under the head. The column headings always stay in view. `Pane` does this by itself for every `FilterBar` with a `search` in its `status`.

`Pane` has the new property `above` for what stands between the head and the search, such as `Pending` and a `Notice`. It scrolls away with the rows. Move these parts from the content of the pane to `above`:

```tsx
<Pane
  label="Orders"
  head={<Bar start={<Tabs label="Views" items={views} />} />}
  above={<Pending label="To do" items={tasks} />}
  status={<FilterBar query={query} state={state()} onChange={change} search={<Input type="search" label="Search orders" />} />}
>
  <Table label="Orders" rows={rows()} columns={columns} />
</Pane>
```

`VirtualList` has the new property `head` for the line with column names that an app draws above its own rows. It stays in view, and the heads of groups stand below it.

A table with `virtual` in such a pane no longer scrolls by itself. It scrolls with the pane.
