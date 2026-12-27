---
"@k2b/ui": minor
---

**Breaking:** `Pending` shows each kind of work as a calm tile without a visible heading. A tile also works as a shortcut for a filter: pass `current` while its filter is set. The tile then stays highlighted, and its target takes the filter away. New: `loading` holds the space while the first items load, and a narrow section shows three of five or more tiles with "Show more".

Rename `title` to `label`. It now names the section only for screen readers. Remove `level` and `actions`, and put an action into the bar above the list or into the `end` of an item. The color of a `mark` no longer has an effect.

```tsx
// Before
<Pending title="Coming up" level={3} actions={[{ label: "All work", href: "/work" }]} items={items} />
// After
<Pending label="Coming up" items={items} />
```
