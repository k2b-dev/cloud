### Preserve quick-action order in existing toolbars

- **What happened:** The calendar's overdue shortcut moved after its filter controls in both visual and keyboard order.
- **Root cause:** The search-led FilterBar composition also moved the quick slot for the existing toolbar variant without search.
- **Error class:** A new presentation changes the ordering contract of an existing variant.
- **Guard:** The calendar-toolbar browser test checks DOM order, left-to-right geometry and Tab order at 1024 and 1440 px. Search-led bars keep their separate composition.
