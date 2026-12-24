### File events had different targets and geometry across views

- **What happened:** Narrow screens gave a disclosure a tiny button box. A wrapped time moved away from its column edge. The administration view drew a different list on phones.
- **Root cause:** A pseudo-element stretched the hit area while the actual control kept the size of its chevron. Separate templates and loading states had separate layout rules.
- **Error class:** A visual affordance and its semantic control have different bounds.
- **Guard:** The Files history browser suite checks the real touch target, time alignment, keyboard focus, both restore paths and four permission combinations. Administration tests check that pending rows keep their position and discard stale names and actions.
